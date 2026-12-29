package store

import (
	"context"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
)

const (
	OK      = "ok"
	Warning = "warning"
	Failed  = "error"
)

// Finding is one result of a check-up. Fix names what the app can offer as a button:
// install, repair, location, mirrors or driver.
type Finding struct {
	Key    string         `json:"key"`
	Level  string         `json:"level"`
	Values map[string]any `json:"values"`
	Fix    string         `json:"fix,omitempty"`
}

// Checkup looks at everything a feature needs, without changing anything.
func (s *Store) Checkup(ctx context.Context, feature string) ([]Finding, error) {
	list, err := s.Status(feature)
	if err != nil {
		return nil, err
	}
	places, err := s.Locations()
	if err != nil {
		return nil, err
	}
	out := []Finding{}
	add := func(key, level, fix string, values map[string]any) {
		out = append(out, Finding{key, level, values, fix})
	}
	if name, memory, driver := gpu(ctx); name != "" {
		add("gpu.found", OK, "", map[string]any{"name": name, "memory_mb": memory, "driver": driver})
	} else {
		add("gpu.missing", Warning, "driver", map[string]any{})
	}
	for _, kind := range kinds {
		for i, l := range places[kind] {
			values := map[string]any{"kind": kind, "folder": l.Path}
			if !l.Connected {
				level := Failed
				if i > 0 {
					level = Warning // What was in it says so itself.
				}
				add("location.offline", level, "location", values)
				continue
			}
			if _, err := os.Stat(l.Path); i == 0 && err == nil {
				if f, err := os.CreateTemp(l.Path, ".slassgear-probe-"); err != nil {
					add("location.notWritable", Failed, "location", values)
				} else {
					f.Close()
					os.Remove(f.Name())
				}
			}
		}
	}
	needs := map[string]int64{}
	missing := []string{}
	for _, st := range list {
		values := map[string]any{"component": st.ID, "path": st.Path}
		switch st.State {
		case Ready:
			add("component.ready", OK, "", values)
		case Damaged:
			add("component.damaged", Failed, "repair", values)
		case Unverified:
			add("component.unverified", Warning, "install", values)
		case Offline:
			add("component.offline", Failed, "location", values)
		default:
			add("component.missing", Failed, "install", values)
		}
		if st.State == Missing || st.State == Partial || st.State == Damaged {
			missing = append(missing, st.ID)
			if st.Kind == lock.Model {
				needs[Models] += st.Disk
			} else {
				needs[Components] += st.Disk
			}
		}
	}
	for kind, need := range needs {
		if l := places[kind][0]; l.Free != nil && *l.Free < need {
			add("disk.low", Failed, "location", map[string]any{"kind": kind, "folder": l.Path, "need": need, "free": *l.Free})
		}
	}
	if len(missing) > 0 {
		found, err := s.reach(ctx, missing)
		if err != nil {
			return nil, err
		}
		out = append(out, found...)
	}
	return out, ctx.Err()
}

// reach asks each source once whether it answers.
func (s *Store) reach(ctx context.Context, ids []string) ([]Finding, error) {
	mirrors, err := s.Mirrors()
	if err != nil {
		return nil, err
	}
	first := map[string]string{} // host: one address there
	var hosts []string
	for _, id := range ids {
		c, err := s.component(id)
		if err != nil {
			return nil, err
		}
		for _, address := range s.urls(c, c.Files[0], mirrors) {
			if u, err := url.Parse(address); err == nil && first[u.Host] == "" {
				first[u.Host] = address
				hosts = append(hosts, u.Host)
			}
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	out := make([]Finding, len(hosts))
	var wait sync.WaitGroup
	for i, host := range hosts {
		wait.Add(1)
		go func() {
			defer wait.Done()
			began := time.Now()
			detail := ""
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, first[host], nil)
			if err == nil {
				req.Header.Set("Range", "bytes=0-0")
				var res *http.Response
				if res, err = s.fetcher.Client.Do(req); err == nil {
					res.Body.Close()
					if res.StatusCode >= 400 {
						detail = "HTTP " + res.Status
					}
				}
			}
			if err != nil {
				detail = err.Error()
			}
			out[i] = Finding{Key: "source.reachable", Level: OK, Values: map[string]any{"host": host, "ms": time.Since(began).Milliseconds()}}
			if detail != "" {
				// One dead source does not matter while another answers.
				out[i] = Finding{Key: "source.unreachable", Level: Warning, Values: map[string]any{"host": host, "detail": detail}}
			}
		}()
	}
	wait.Wait()
	if !slices.ContainsFunc(out, func(f Finding) bool { return f.Level == OK }) {
		out = append(out, Finding{Key: "source.noneReachable", Level: Failed, Values: map[string]any{}, Fix: "mirrors"})
	}
	return out, nil
}

// gpu asks the NVIDIA driver, which every pack so far needs.
func gpu(ctx context.Context) (name string, memoryMB int64, driver string) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits")
	hideWindow(cmd)
	data, err := cmd.Output()
	if err != nil {
		return "", 0, ""
	}
	line, _, _ := strings.Cut(string(data), "\n")
	fields := strings.Split(line, ",")
	if len(fields) != 3 {
		return "", 0, ""
	}
	memoryMB, _ = strconv.ParseInt(strings.TrimSpace(fields[1]), 10, 64)
	return strings.TrimSpace(fields[0]), memoryMB, strings.TrimSpace(fields[2])
}

func errorText(err error) any {
	if err == nil {
		return nil
	}
	return map[string]string{"key": fault.Key(err), "detail": err.Error()}
}

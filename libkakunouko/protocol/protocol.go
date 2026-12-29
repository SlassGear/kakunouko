// Package protocol serves one app over its child process's stdin and stdout, one JSON
// object per line. There is no port, and it ends when the app closes stdin.
//
//	-> {"id":1,"method":"hello","params":{"protocol":1,"lock":"…/components.json","version":"0.15.0"}}
//	<- {"id":1,"result":{…}}
//	<- {"id":2,"progress":{…}}
//	<- {"id":2,"error":{"key":"disk.full","detail":"…","values":{…}}}
package protocol

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"sync"
	"time"

	"github.com/SlassGear/kakunouko/libkakunouko/fault"
	"github.com/SlassGear/kakunouko/libkakunouko/fetch"
	"github.com/SlassGear/kakunouko/libkakunouko/lock"
	"github.com/SlassGear/kakunouko/libkakunouko/store"
)

// Version changes only when an older client could no longer work.
const Version = 1

type request struct {
	ID     int64           `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

type response struct {
	ID       int64           `json:"id"`
	Result   any             `json:"result,omitempty"`
	Progress *fetch.Progress `json:"progress,omitempty"`
	Error    *fault.Error    `json:"error,omitempty"`
}

type server struct {
	program    string
	appVersion string // set by hello, before anything else runs
	outMu      sync.Mutex
	out        *json.Encoder

	mu      sync.Mutex
	store   *store.Store
	running map[int64]context.CancelFunc
	jobs    sync.WaitGroup
}

// Serve answers until in ends, then stops what is still running and returns.
func Serve(ctx context.Context, in io.Reader, out io.Writer, program string) error {
	ctx, cancel := context.WithCancel(ctx)
	s := &server{program: program, out: json.NewEncoder(out), running: map[int64]context.CancelFunc{}}
	s.out.SetEscapeHTML(false)
	defer func() {
		cancel()
		s.jobs.Wait()
		if s.store != nil {
			s.store.Close()
		}
	}()
	lines := bufio.NewScanner(in)
	lines.Buffer(make([]byte, 64<<10), 4<<20)
	for lines.Scan() {
		var r request
		if err := json.Unmarshal(lines.Bytes(), &r); err != nil {
			s.send(response{Error: fault.New("request.invalid", nil, "%w", err)})
			continue
		}
		if r.Method == "cancel" {
			s.cancel(r)
			continue
		}
		if r.Method == "hello" {
			// The others need its result, so it is not done beside them.
			s.answer(ctx, r)
			continue
		}
		jobCtx, stop := context.WithCancel(ctx)
		s.mu.Lock()
		_, taken := s.running[r.ID]
		if !taken {
			s.running[r.ID] = stop
		}
		s.mu.Unlock()
		if taken {
			stop()
			s.send(response{ID: r.ID, Error: fault.New("request.invalid", nil, "id %d is in use", r.ID)})
			continue
		}
		s.jobs.Add(1)
		go func() {
			defer s.jobs.Done()
			defer stop()
			// Free the id first: the client may use it again as soon as it has the answer.
			result, err := s.handle(jobCtx, r)
			s.mu.Lock()
			delete(s.running, r.ID)
			s.mu.Unlock()
			s.reply(r.ID, result, err)
		}()
	}
	return lines.Err()
}

func (s *server) cancel(r request) {
	var p struct{ ID int64 }
	err := json.Unmarshal(r.Params, &p)
	s.mu.Lock()
	if stop := s.running[p.ID]; stop != nil {
		stop()
	}
	s.mu.Unlock()
	s.reply(r.ID, nil, err)
}

func (s *server) answer(ctx context.Context, r request) {
	result, err := s.handle(ctx, r)
	s.reply(r.ID, result, err)
}

func (s *server) reply(id int64, result any, err error) {
	if err != nil {
		s.send(response{ID: id, Error: failure(err)})
		return
	}
	if result == nil {
		result = struct{}{}
	}
	s.send(response{ID: id, Result: result})
}

func failure(err error) *fault.Error {
	var e *fault.Error
	switch {
	case errors.Is(err, context.Canceled):
		return fault.New("cancelled", nil, "cancelled")
	case errors.As(err, &e):
		return e
	}
	return fault.New("internal", nil, "%w", err)
}

func (s *server) send(r response) {
	s.outMu.Lock()
	defer s.outMu.Unlock()
	s.out.Encode(r) // If the app is gone, stdin ends too.
}

func params[T any](r request) (p T, err error) {
	if len(r.Params) > 0 {
		if err = json.Unmarshal(r.Params, &p); err != nil {
			err = fault.New("request.invalid", nil, "%s: %w", r.Method, err)
		}
	}
	return p, err
}

func (s *server) handle(ctx context.Context, r request) (any, error) {
	if r.Method == "hello" {
		return s.hello(ctx, r)
	}
	s.mu.Lock()
	st := s.store
	s.mu.Unlock()
	if st == nil {
		return nil, fault.New("request.invalid", nil, "say hello first")
	}
	progress := func(p fetch.Progress) { s.send(response{ID: r.ID, Progress: &p}) }
	switch r.Method {
	case "status":
		p, err := params[struct{ Feature string }](r)
		if err != nil {
			return nil, err
		}
		return st.Status(p.Feature)
	case "install", "repair":
		p, err := params[struct {
			Feature string
			Replace bool
		}](r)
		if err != nil {
			return nil, err
		}
		return nil, st.Install(ctx, p.Feature, store.InstallOptions{Repair: r.Method == "repair", Replace: p.Replace, Progress: progress})
	case "adopt":
		p, err := params[struct{ Component, Folder string }](r)
		if err != nil {
			return nil, err
		}
		ok, err := st.Adopt(ctx, p.Component, p.Folder)
		return map[string]bool{"adopted": ok}, err
	case "path":
		p, err := params[struct{ Component string }](r)
		if err != nil {
			return nil, err
		}
		path, err := st.Path(p.Component)
		return map[string]string{"path": path}, err
	case "model.choose":
		p, err := params[struct{ Component, Path string }](r)
		if err != nil {
			return nil, err
		}
		return nil, st.ChooseFile(ctx, p.Component, p.Path)
	case "model.fetch":
		p, err := params[struct {
			URLs         []string
			Path, SHA256 string
			Tokens       map[string]string
		}](r)
		if err != nil {
			return nil, err
		}
		return st.FetchModel(ctx, store.UserFile{URLs: p.URLs, Path: p.Path, SHA256: p.SHA256, Tokens: p.Tokens, Progress: progress})
	case "mirrors.get":
		return st.Mirrors()
	case "mirrors.set":
		p, err := params[store.Mirrors](r)
		if err != nil {
			return nil, err
		}
		return nil, st.SetMirrors(ctx, p)
	case "locations.get":
		return st.Locations()
	case "locations.check":
		p, err := params[struct{ Kind, Path string }](r)
		if err != nil {
			return nil, err
		}
		return st.CheckLocation(p.Kind, p.Path)
	case "locations.set":
		p, err := params[struct {
			Kind, Path string
			Keep       *bool // the folders used so far; yes when left out
			ReadOnly   bool  `json:"read_only"`
		}](r)
		if err != nil {
			return nil, err
		}
		if p.ReadOnly {
			return nil, st.ReadLocation(ctx, p.Kind, p.Path, progress)
		}
		return nil, st.SetLocation(ctx, p.Kind, p.Path, p.Keep == nil || *p.Keep, progress)
	case "locations.move":
		p, err := params[struct {
			Kind, Path string
			Own        bool
		}](r)
		if err != nil {
			return nil, err
		}
		return nil, st.MoveLocation(ctx, p.Kind, p.Path, store.MoveOptions{Own: p.Own, Progress: progress})
	case "bundle.inspect":
		p, err := params[struct{ Path string }](r)
		if err != nil {
			return nil, err
		}
		return st.InspectBundle(p.Path)
	case "bundle.import":
		p, err := params[struct {
			Path        string
			ModelFolder string `json:"model_folder"`
			Reference   bool
		}](r)
		if err != nil {
			return nil, err
		}
		return nil, st.ImportBundle(ctx, p.Path, store.ImportOptions{Reference: p.Reference, ModelFolder: p.ModelFolder, Progress: progress})
	case "bundle.create":
		p, err := params[struct {
			Folder, Platform string
			Features         []string
		}](r)
		if err != nil {
			return nil, err
		}
		path, err := st.CreateBundle(ctx, p.Folder, store.CreateOptions{Features: p.Features, Platform: p.Platform, Version: s.appVersion, Progress: progress})
		return map[string]string{"path": path}, err
	case "usage":
		p, err := params[struct{ Locks []string }](r)
		if err != nil {
			return nil, err
		}
		return st.Usage(p.Locks...)
	case "clean":
		p, err := params[struct{ Paths, Locks []string }](r)
		if err != nil {
			return nil, err
		}
		freed, err := st.Clean(ctx, p.Paths, progress, p.Locks...)
		return map[string]int64{"freed": freed}, err
	case "checkup":
		p, err := params[struct{ Feature string }](r)
		if err != nil {
			return nil, err
		}
		return st.Checkup(ctx, p.Feature)
	case "diagnostics":
		p, err := params[struct {
			Target string
			Logs   []string
		}](r)
		if err != nil {
			return nil, err
		}
		return nil, st.Diagnostics(ctx, p.Target, p.Logs, s.program)
	case "release.check":
		p, err := params[struct {
			URLs            []string
			Keys            map[string]string
			Channel, Target string
			Current         string // for a visitor, which has no version of its own
			MaxAgeSeconds   int64  `json:"max_age_seconds"`
		}](r)
		if err != nil {
			return nil, err
		}
		if p.Current == "" {
			p.Current = s.appVersion
		}
		return st.CheckRelease(ctx, store.ReleaseOptions{URLs: p.URLs, Keys: p.Keys, Channel: p.Channel, Target: p.Target,
			Current: p.Current, MaxAge: time.Duration(p.MaxAgeSeconds) * time.Second})
	}
	return nil, fault.New("request.unknown", map[string]any{"method": r.Method}, "unknown method %s", r.Method)
}

func (s *server) hello(ctx context.Context, r request) (any, error) {
	p, err := params[struct {
		Protocol            int
		Lock, Version, Path string
	}](r)
	if err != nil {
		return nil, err
	}
	if p.Protocol != Version {
		return nil, fault.New("protocol.unsupported", map[string]any{"protocol": Version}, "protocol %d is not supported", p.Protocol)
	}
	if s.store != nil {
		return nil, fault.New("request.invalid", nil, "hello was already said")
	}
	l, err := lock.Load(p.Lock)
	if err != nil {
		return nil, fault.New("lock.invalid", nil, "%w", err)
	}
	st, err := store.Open(ctx, store.Options{Lock: l, LockPath: p.Lock, Version: p.Version, Path: p.Path,
		Fetcher: fetch.New("kakunouko/" + s.program)})
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.store, s.appVersion = st, p.Version
	s.mu.Unlock()
	platform, _ := store.Platform()
	return map[string]any{"protocol": Version, "version": s.program, "app": l.App, "platform": platform}, nil
}

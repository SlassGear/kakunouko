package fetch

import (
	"sync"
	"time"
)

type Progress struct {
	Stage      string `json:"stage"` // download, verify, unpack, copy, waiting
	Component  string `json:"component,omitempty"`
	File       string `json:"file,omitempty"`
	BytesDone  int64  `json:"bytes_done"`
	BytesTotal int64  `json:"bytes_total"`
	Rate       int64  `json:"rate"` // bytes per second
	Source     string `json:"source,omitempty"`
	Step       int    `json:"step,omitempty"`
	Steps      int    `json:"steps,omitempty"`
}

// Meter counts the bytes of one job and reports a few times per second. A nil Meter
// counts nothing.
type Meter struct {
	mu         sync.Mutex
	emit       func(Progress)
	p          Progress
	rate       float64
	mark, last time.Time
	markDone   int64
}

// NewMeter starts from p, which names the job and its total.
func NewMeter(emit func(Progress), p Progress) *Meter {
	return &Meter{emit: emit, p: p, mark: time.Now()}
}

func (m *Meter) Done() int64 {
	if m == nil {
		return 0
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.p.BytesDone
}

// Stage starts another kind of work on file.
func (m *Meter) Stage(stage, file string) { m.stage(stage, file, "") }

func (m *Meter) stage(stage, file, source string) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.p.Stage, m.p.File, m.p.Source = stage, file, source
	m.send(true)
}

func (m *Meter) Add(n int64) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.p.BytesDone += n
	m.send(m.p.BytesDone == m.p.BytesTotal)
}

// Write lets a copy count its bytes.
func (m *Meter) Write(p []byte) (int, error) {
	m.Add(int64(len(p)))
	return len(p), nil
}

// rewind goes back to done for another try. The resumed bytes that will be counted
// again are not download speed.
func (m *Meter) rewind(done, resumed int64) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.p.BytesDone, m.markDone, m.mark = done, done+resumed, time.Now()
}

func (m *Meter) send(force bool) {
	now := time.Now()
	if m.emit == nil || (!force && now.Sub(m.last) < 250*time.Millisecond) {
		return
	}
	if past := now.Sub(m.mark); past >= time.Second {
		sample := max(float64(m.p.BytesDone-m.markDone)/past.Seconds(), 0)
		// Smooth across seconds, so that a stalled block does not zero the rate.
		if m.rate == 0 {
			m.rate = sample
		} else {
			m.rate = m.rate*0.6 + sample*0.4
		}
		m.mark, m.markDone = now, m.p.BytesDone
	}
	m.last = now
	m.p.Rate = int64(m.rate)
	m.emit(m.p)
}

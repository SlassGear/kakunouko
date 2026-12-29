// Package strictjson reads JSON that decides what gets installed. encoding/json
// alone keeps the last of two repeated fields and matches names in any case, so
// two readers could understand one file differently.
package strictjson

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
)

const maxDepth = 32

// Object is a decoded JSON object. Numbers are json.Number.
type Object = map[string]any

// Decode reads exactly one value and refuses repeated fields.
func Decode(data []byte) (any, error) {
	d := json.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	v, err := value(d, 0)
	if err != nil {
		return nil, err
	}
	if _, err := d.Token(); !errors.Is(err, io.EOF) {
		return nil, errors.New("text after the JSON value")
	}
	return v, nil
}

func value(d *json.Decoder, depth int) (any, error) {
	if depth > maxDepth {
		return nil, errors.New("nested too deeply")
	}
	t, err := d.Token()
	if err != nil {
		return nil, err
	}
	switch t {
	case json.Delim('{'):
		o := Object{}
		for d.More() {
			k, err := d.Token()
			if err != nil {
				return nil, err
			}
			key := k.(string)
			if _, ok := o[key]; ok {
				return nil, fmt.Errorf("repeated field %q", key)
			}
			if o[key], err = value(d, depth+1); err != nil {
				return nil, err
			}
		}
		_, err := d.Token()
		return o, err
	case json.Delim('['):
		list := []any{}
		for d.More() {
			v, err := value(d, depth+1)
			if err != nil {
				return nil, err
			}
			list = append(list, v)
		}
		_, err := d.Token()
		return list, err
	}
	return t, nil
}

// Fields checks that v is an object with every required field and no unknown one.
func Fields(v any, where string, required, optional []string) (Object, error) {
	o, ok := v.(Object)
	if !ok {
		return nil, fmt.Errorf("%s: expected an object", where)
	}
	known := map[string]bool{}
	var missing, extra []string
	for _, k := range required {
		known[k] = true
		if _, ok := o[k]; !ok {
			missing = append(missing, k)
		}
	}
	for _, k := range optional {
		known[k] = true
	}
	for k := range o {
		if !known[k] {
			extra = append(extra, k)
		}
	}
	sort.Strings(missing)
	sort.Strings(extra)
	if len(missing) > 0 {
		return nil, fmt.Errorf("%s: missing %s", where, strings.Join(missing, ", "))
	}
	if len(extra) > 0 {
		return nil, fmt.Errorf("%s: unknown field %s", where, strings.Join(extra, ", "))
	}
	return o, nil
}

// Positive reads a whole number above zero that JavaScript can also hold exactly.
func Positive(v any) (int64, bool) {
	n, ok := v.(json.Number)
	if !ok {
		return 0, false
	}
	i, err := n.Int64()
	return i, err == nil && i > 0 && i < 1<<53
}

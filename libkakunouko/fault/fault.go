// Package fault carries failures an app shows to its user.
package fault

import (
	"errors"
	"fmt"
)

// Error has a stable Key that apps translate, e.g. disk.full, and Values for the text.
type Error struct {
	Key    string         `json:"key"`
	Detail string         `json:"detail"`
	Values map[string]any `json:"values,omitempty"`
	cause  error
}

func (e *Error) Error() string {
	if e.Detail == "" {
		return e.Key
	}
	return e.Key + ": " + e.Detail
}

func (e *Error) Unwrap() error { return e.cause }

func New(key string, values map[string]any, format string, args ...any) *Error {
	err := fmt.Errorf(format, args...)
	return &Error{Key: key, Detail: err.Error(), Values: values, cause: errors.Unwrap(err)}
}

// Key returns the key of err, or "".
func Key(err error) string {
	var e *Error
	if errors.As(err, &e) {
		return e.Key
	}
	return ""
}

package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestOnlyConfirmedRemovalDiscardsCredentials(t *testing.T) {
	for _, tt := range []struct {
		status  int
		body    string
		removed bool
	}{
		{401, `{"error":"not logged in"}`, false},
		{403, `{"error":"denied"}`, false},
		{503, "head unavailable", false},
		{410, "<html>route gone</html>", false},
		{410, `{"reason":"removed"}`, true},
		{410, `{"error":"this machine is no longer on the mesh hub"}`, true},
	} {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(tt.status)
			_, _ = w.Write([]byte(tt.body))
		}))
		err := call("GET", s.URL+"/hub/v1/node", "node", nil, nil)
		s.Close()
		if err == nil || errors.Is(err, errRemoved) != tt.removed {
			t.Errorf("%d %s: %v", tt.status, tt.body, err)
		}
	}
}

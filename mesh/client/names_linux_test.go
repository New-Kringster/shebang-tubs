package main

import (
	"reflect"
	"testing"
)

func TestParseResolv(t *testing.T) {
	servers, search, options := parseResolv("# Docker\nnameserver 127.0.0.11\nsearch lan example.com\noptions ndots:0\n; old\noptions edns0 trust-ad\n")
	if !reflect.DeepEqual(servers, []string{"127.0.0.11"}) || !reflect.DeepEqual(search, []string{"lan", "example.com"}) || !reflect.DeepEqual(options, []string{"ndots:0", "edns0 trust-ad"}) {
		t.Fatalf("%v %v %v", servers, search, options)
	}
}

func TestMeshSearchDomains(t *testing.T) {
	zones := []string{"mesh.internal"}
	for _, tt := range []struct {
		server string
		search []string
		want   []string
	}{
		{"127.0.0.11", []string{"."}, []string{"."}},
		{"127.0.0.11", nil, nil},
		{"127.0.0.11", []string{"lan"}, []string{"lan"}},
		{"192.0.2.1", []string{".", "lan", "mesh.internal"}, []string{"mesh.internal", "lan"}},
	} {
		got := searchDomains([]string{tt.server}, tt.search, zones)
		if !reflect.DeepEqual(got, tt.want) {
			t.Errorf("%s %v: got %v, want %v", tt.server, tt.search, got, tt.want)
		}
	}
}

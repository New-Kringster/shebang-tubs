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

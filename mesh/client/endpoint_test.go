package main

import "testing"

func TestWireGuardEndpointFamilies(t *testing.T) {
	t.Setenv("SHEBANG_MESH_HUB_ENDPOINT", "")
	for _, endpoint := range []string{"192.0.2.1:51820", "[2001:db8::1]:51820"} {
		var cfg Config
		cfg.Hub.Endpoint = endpoint
		peer, err := hubPeer(&cfg)
		if err != nil || peer.Endpoint != endpoint {
			t.Fatalf("hubPeer(%s): %v %v", endpoint, peer, err)
		}
		spec, err := specOf(&cfg)
		if err != nil || spec.endpoint != endpoint {
			t.Fatalf("specOf(%s): %v %v", endpoint, spec, err)
		}
	}
}

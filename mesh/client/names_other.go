//go:build !linux

package main

// pointDNS: elsewhere machines are reached by address for now.
func pointDNS(mode, iface, stateDir string, zones []string) (string, []string, func(), error) {
	return "", nil, nil, nil
}

func restoreResolv(string) {}

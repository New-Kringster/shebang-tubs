//go:build !linux

package main

import "errors"

var errNoKernel = errors.New("no kernel WireGuard on this system")

func newKernelTunnel(int) (tunnel, error) { return nil, errNoKernel }

func dropInterface() {}

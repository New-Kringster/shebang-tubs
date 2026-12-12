package main

import (
	"errors"

	"golang.zx2c4.com/wireguard/tun"
)

// Joining Windows for good needs the Wintun driver and a Windows service; not
// built yet. Assist sessions need neither and work on Windows.
const supportsJoin = false
const installDir = ""

func requireRoot(string) {}

var errWindows = errors.New("not available on Windows yet")

func createTun(int) (tun.Device, string, error)          { return nil, "", errWindows }
func configureInterface(string, string, []string) error { return errWindows }
func serviceAvailable() bool                             { return false }
func installService(string, string) error                { return errWindows }
func removeService() error                               { return nil }

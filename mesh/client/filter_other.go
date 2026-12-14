//go:build !linux

package main

import "errors"

// Elsewhere there is no filter yet, so the machine's traffic stays on the hub,
// which checks everything.

func filterReady() bool                 { return false }
func applyFilter(string, *Filter) error { return errors.New("no filter on this system") }
func removeFilter()                     {}
func filterDenied(string) []denied      { return nil }

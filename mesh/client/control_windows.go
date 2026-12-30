package main

import "errors"

// Joining for good isn't available on Windows yet, so there is no tunnel to switch.
const controlPath = ""

type control struct{ switched chan struct{} }

func startControl(*State, string, string) (*control, error) { return nil, errors.ErrUnsupported }
func (c *control) close()                                   {}
func (c *control) off() bool                                { return false }
func (c *control) untilOn()                                 {}
func (c *control) keep(st *State, dir string, cfg *Config) {
	st.Config = cfg
	_ = saveState(dir, st)
}
func again(string) {}

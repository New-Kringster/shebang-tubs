package main

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"time"
)

// The namespace holder keeps Docker DNS, service aliases and published ports.
// Only the instance gateway owns WireGuard keys and forwards between networks.
func init() {
	if len(os.Args) == 2 && os.Args[1] == "leaf" {
		if err := leaf(defaultStateDir(), os.Getenv("TUBD_ROUTER"), os.Getenv("TUBD_LINK")); err != nil {
			fail("mesh attachment: %v", err)
		}
		os.Exit(0)
	}
}

func leaf(dir, router, via string) error {
	if net.ParseIP(router).To4() == nil || net.ParseIP(via).To4() == nil {
		return fmt.Errorf("invalid gateway link")
	}
	st, err := loadState(dir)
	if err != nil || st.Removed || st.Config == nil {
		return fmt.Errorf("no active enrollment")
	}
	file := filepath.Join(dir, "uplink.json")
	data, _ := json.Marshal(map[string]any{"router": router, "via": via, "heartbeat": true})
	if err = os.WriteFile(file+".tmp", data, 0600); err != nil {
		return err
	}
	if err = os.Rename(file+".tmp", file); err != nil {
		return err
	}
	var resolver *names
	var address string
	previous := map[string]bool{}
	for {
		var cfg struct {
			ID, Address, Block, Head string
			Remote                   []string
			Disabled                 bool
			DNS                      *DNSInfo
		}
		raw, err := os.ReadFile(filepath.Join(dir, "downlink.json"))
		if err == nil && json.Unmarshal(raw, &cfg) == nil && cfg.ID == st.Config.Node.ID {
			if cfg.Disabled {
				cfg.Address = ""
			}
			previousAddress := address
			if address != cfg.Address {
				if address != "" {
					_ = run("ip", "addr", "del", address+"/32", "dev", "lo")
				}
				if cfg.Address != "" {
					if err = run("ip", "addr", "replace", cfg.Address+"/32", "dev", "lo"); err != nil {
						return err
					}
					for _, dst := range []string{cfg.Block, cfg.Head + "/32"} {
						if err = run("ip", "route", "replace", dst, "via", router, "src", cfg.Address, "mtu", "1320"); err != nil {
							return err
						}
					}
				}
				address = cfg.Address
			}
			next := map[string]bool{}
			if address != "" {
				for _, ip := range cfg.Remote {
					if net.ParseIP(ip).To4() == nil {
						continue
					}
					next[ip] = true
					if !previous[ip] || address != previousAddress {
						if err = run("ip", "route", "replace", ip+"/32", "via", router, "src", address, "mtu", "1320"); err != nil {
							return err
						}
					}
				}
			}
			for ip := range previous {
				if !next[ip] {
					_ = run("ip", "route", "del", ip+"/32", "via", router)
				}
			}
			previous = next
			if resolver == nil {
				resolver = startNames(cfg.DNS, "lo", dir)
			} else {
				resolver.set(cfg.DNS)
			}
		}
		time.Sleep(2 * time.Second)
		now := time.Now()
		if err = os.Chtimes(file, now, now); err != nil {
			return err
		}
	}
}

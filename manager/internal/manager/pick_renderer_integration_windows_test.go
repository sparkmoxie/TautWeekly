//go:build windows

package manager

import (
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

// The integration harness runs the production Manager without attaching a
// tray icon to the headless CI desktop. It uses the normal Windows renderer.
func TestServePickIntegration(t *testing.T) {
	root := os.Getenv("TAUTWEEKLY_PICK_INTEGRATION_ROOT")
	if root == "" {
		t.Skip("started by the virtual Plex integration harness")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	server, err := New(Options{
		ListenAddress:  listener.Addr().String(),
		TautWeeklyRoot: filepath.Join(root, "app"),
		DataDir:        filepath.Join(root, "manager"),
		RuntimeMode:    "windows",
	})
	if err != nil {
		t.Fatal(err)
	}
	ready := filepath.Join(root, "manager-ready")
	if err := os.WriteFile(ready+".tmp", []byte("http://"+listener.Addr().String()), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(ready+".tmp", ready); err != nil {
		t.Fatal(err)
	}
	t.Fatal(http.Serve(listener, server.Handler()))
}

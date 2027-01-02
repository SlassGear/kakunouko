PYTHON ?= python3
LAUNCHER := npm --prefix launcher
# The settings, models and installed tools of dev-demo, apart from the real ones.
DEMO_HOME := $(CURDIR)/.dev-home
# Asked for with the real home, where version managers look for node. The first time it also tells that it downloads Electron.
ELECTRON = $$(cd launcher && node -p "require('electron')" | tail -n 1)

.PHONY: help bootstrap build dev dev-demo test test-e2e pack

help:
	@echo "make bootstrap   Install the launcher's dependencies (again after they change)"
	@echo "make dev         Build and start the launcher with your real settings and models"
	@echo "make dev-demo    The same with an empty home in .dev-home, apart from your own data"
	@echo "make test        Go, Python client and launcher tests"
	@echo "make test-e2e    Launcher UI tests, without a window on Linux (needs xvfb-run)"
	@echo "make pack        Package the launcher into launcher/release"

bootstrap:
	$(LAUNCHER) ci

launcher/node_modules:
	$(LAUNCHER) ci

build: launcher/node_modules
	$(LAUNCHER) run kit
	$(LAUNCHER) run build

dev: build
	env -u ELECTRON_RUN_AS_NODE $(LAUNCHER) start

dev-demo: build
	mkdir -p "$(DEMO_HOME)"
	env -u ELECTRON_RUN_AS_NODE -u XDG_CONFIG_HOME -u XDG_DATA_HOME -u XDG_CACHE_HOME \
		HOME="$(DEMO_HOME)" SLASSGEAR_HOME="$(DEMO_HOME)/slassgear" \
		"$(ELECTRON)" launcher --user-data-dir="$(DEMO_HOME)/launcher"

test: launcher/node_modules
	go vet ./...
	go test -race ./...
	$(PYTHON) -m unittest discover -s libkakunouko/python/tests
	$(LAUNCHER) test

test-e2e: build
	$(LAUNCHER) run test:e2e

pack: build
	$(LAUNCHER) run pack

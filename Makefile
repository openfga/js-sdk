.PHONY: help install build test lint lint-fix audit clean all \
	update-equivalent-checks-cases check-equivalent-checks-cases \
	update-equivalent-checks-copy check-equivalent-checks-copy

# openfga/language commit to copy the shared equivalent-checks cases from
LANGUAGE_REF ?= 86e53d9b3aa45b7aa56d79c1b38745f5f0a524fe

# openfga/language commit to copy pkg/js/util/equivalent-checks from. It's a pinned copy, not a dependency, because
# @openfga/syntax-transformer, the package it's in, would bring antlr4, ajv and yaml into every install.
EQUIVALENT_CHECKS_REF ?= 94d9bfc095ac0fa0d1769aa6c9926e6df7e8b614
EQUIVALENT_CHECKS_DIR := internal/equivalent-checks
EQUIVALENT_CHECKS_CASES := tests/data/equivalent-checks-cases.json

# Default target
help:
	@echo "Available targets:"
	@echo "  make install         - Install dependencies"
	@echo "  make build           - Build the project"
	@echo "  make test            - Run tests"
	@echo "  make lint            - Run linter"
	@echo "  make lint-fix        - Run linter with auto-fix"
	@echo "  make audit           - Audit dependencies for vulnerabilities"
	@echo "  make clean           - Clean build artifacts"
	@echo "  make all             - Install, build, lint, check and test"
	@echo "  make update-equivalent-checks-cases   - Copy the shared equivalent-checks cases from openfga/language (LANGUAGE_REF=<commit>)"
	@echo "  make check-equivalent-checks-cases    - Check the copied cases match openfga/language at LANGUAGE_REF"
	@echo "  make update-equivalent-checks-copy    - Copy pkg/js/util/equivalent-checks from openfga/language (EQUIVALENT_CHECKS_REF=<commit>)"
	@echo "  make check-equivalent-checks-copy     - Check the copy matches openfga/language at EQUIVALENT_CHECKS_REF"

# Install dependencies
install:
	npm ci

# Build the project
build:
	npm run build

# Run tests
test:
	npm test

# Run linter
lint:
	npm run lint

# Check lint, test and audit
check: lint audit test

# Run linter with auto-fix
lint-fix:
	npm run lint:fix

# Audit dependencies
audit:
	npm audit

# Clean build artifacts
clean:
	rm -rf dist/

# Run all checks (install, build, lint, check and test)
all: install build check clean
	@echo "All checks passed!"

# Copy the shared equivalent-checks cases from openfga/language
# Usage: make update-equivalent-checks-cases LANGUAGE_REF=<commit>
update-equivalent-checks-cases:
	curl -fsSL https://raw.githubusercontent.com/openfga/language/$(LANGUAGE_REF)/tests/data/equivalent-checks-cases.json -o $(EQUIVALENT_CHECKS_CASES)

# Check that the copied equivalent-checks cases match openfga/language at LANGUAGE_REF
check-equivalent-checks-cases:
	curl -fsSL https://raw.githubusercontent.com/openfga/language/$(LANGUAGE_REF)/tests/data/equivalent-checks-cases.json | diff -q - $(EQUIVALENT_CHECKS_CASES)

# Copy pkg/js/util/equivalent-checks from openfga/language into internal/equivalent-checks
# Usage: make update-equivalent-checks-copy EQUIVALENT_CHECKS_REF=<commit>
update-equivalent-checks-copy:
	@tmp=$$(mktemp -d) && trap 'rm -rf "$$tmp"' EXIT && \
	$(call extract-equivalent-checks,$$tmp) && \
	rm -f $(EQUIVALENT_CHECKS_DIR)/*.ts && \
	cp "$$tmp"/*.ts $(EQUIVALENT_CHECKS_DIR)/

# Check that the copy matches openfga/language at EQUIVALENT_CHECKS_REF
check-equivalent-checks-copy:
	@tmp=$$(mktemp -d) && trap 'rm -rf "$$tmp"' EXIT && \
	$(call extract-equivalent-checks,$$tmp) && \
	diff -r -x README.md "$$tmp" $(EQUIVALENT_CHECKS_DIR)

# Extracts pkg/js/util/equivalent-checks at EQUIVALENT_CHECKS_REF into the directory $(1). Its tests are in pkg/js/tests.
define extract-equivalent-checks
curl -fsSL https://codeload.github.com/openfga/language/tar.gz/$(EQUIVALENT_CHECKS_REF) | \
	tar -xz -C "$(1)" --strip-components=5 \
	"language-$(EQUIVALENT_CHECKS_REF)/pkg/js/util/equivalent-checks"
endef

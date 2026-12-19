# SAM runs on x86 CI hosts. Install binaries for the API's Linux ARM64 runtime.
build-ReceiptImageLayer:
	mkdir -p "$(ARTIFACTS_DIR)/nodejs"
	cp package.json package-lock.json "$(ARTIFACTS_DIR)/nodejs/"
	cd "$(ARTIFACTS_DIR)/nodejs" && npm ci --workspaces=false --ignore-scripts --include=optional --os=linux --cpu=arm64 --libc=glibc --no-audit --no-fund
	test -f "$(ARTIFACTS_DIR)/nodejs/node_modules/@img/sharp-linux-arm64/lib/sharp-linux-arm64.node"

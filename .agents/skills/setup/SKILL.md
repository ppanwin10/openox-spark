---
name: setup
description: Set up OpenOx for CLI, macOS app, or iOS development. Use for dependencies, simulator provisioning, signing, bundled services, first launch, contribution preparation, or setup troubleshooting.
---

# Setup

Follow the repository's [SETUP.md](../../../SETUP.md) for the steps. This skill adds the rules an agent must follow on top of them.

## Ground rules

- Inspect existing tools and configuration before changing anything. Preserve the contributor's devices, bundle ID, signing team, `apps/ios/Local.xcconfig` and local data.
- Keep machine-specific values in ignored files. Never put a team ID, certificate, profile or credential in tracked files.
- On Linux, use the CLI and repository tooling only; native apps require a Mac.
- Don't overwrite an unrelated `ox` executable on PATH. Link the CLI from `apps/cli`, not the workspace root.
- Report what you actually verified and any remaining blockers. A successful build or launch is not verification; check onboarding or the main screen.

## Simulator

Use the fixed `ox-1`–`ox-5` pool and reserve a device before booting, installing or launching. Follow [simulator provisioning and QA](references/simulator.md) for claims, signing checks, loopback endpoints and cleanup. Release your claim and shut down any simulator you booted when done.

For seeded QA, use [device templates](references/device-templates.md). [ChatGPT login transfer](references/chatgpt-login.md) is a separate, opt-in workflow.

## Mac app

- Stop an existing Mac app before launching another, and never reuse an iOS container for it.
- `OX_PROFILE_ENDPOINT` selects the port, not the interface. For Debug-only local verification, launch with `OX_PROFILE_LOOPBACK=1 OX_PROFILE_ENDPOINT=ws://127.0.0.1:19876`.

## iPhone signing

If provisioning fails, follow [signing diagnostics](references/simulator.md#ios-signing-and-local-configuration). Don't create, revoke or replace certificates as a routine setup step.

## Contributing

The [build guide](../build/SKILL.md) covers native builds and project generation. Follow the [release guide](../release/SKILL.md#app-store-releases) only for App Store work. Keep credentials and diagnostics outside Git.

## Linux Host

`apps/linux` runs an always-on Host and its web client on Linux or macOS. Start it with `bun apps/linux/src/main.ts serve`; it listens on `127.0.0.1:9876` and keeps data in `~/.local/share/openox-host` unless `--port`, `--listen` or `--data` (or `OPENOX_HOST_DATA`) say otherwise. Keep the listener on loopback and publish it only through a private network, such as an SSH tunnel or `tailscale serve`; never bind a public interface.

- For account-free local app access, explicitly add `--local-network <assigned-private-ip>` to `serve`. It retains loopback and adds private-interface TLS and bounded Bonjour discovery. Scan/paste the Host invitation in native Host and connections; discovery does not establish trust. Browser access still needs loopback or trusted HTTPS. The Linux README documents the default user-service drop-in; outside routes remain optional and self-managed.

- Pair a browser with the code from `bun apps/linux/src/main.ts pair` (single use, ten minutes). When the Host has an address phones can reach (`--url`, `OPENOX_PUBLIC_URL`, or the `deploy/tailscale.sh` address, which the script also prints a QR code for), `pair` prints a QR code for `https://<address>/#/pair/<code>`: scanning it with a phone's camera opens the pairing page with the code filled in, and one tap pairs. Paired devices can create further codes, shown with the same QR code when the page was opened on a reachable address, and revoke devices in Settings.
- For the `ox` CLI, create a token with `bun apps/linux/src/main.ts token --name <device>` and set it as `OX_HOST_TOKEN`; the CLI sends it only when the variable is set.
- Add provider keys, or pair local machines that run an OpenAI-compatible model server (vLLM, Ollama, LM Studio) by address under Settings → Models; any number of machines can be paired and each one's models are found automatically. The Host stores keys in its data directory with owner-only permissions and ignores API-key environment variables. A local model server needs tool calling and reasoning output enabled for its model family, such as vLLM's `--enable-auto-tool-choice`, `--tool-call-parser` and `--reasoning-parser`. Turn on "Accepts images" for a vision model so image attachments reach it. When the server lists a `max_model_len` for the model (vLLM does), saving the endpoint uses it as the context window and allows a quarter of it, at most 16,384 tokens, for each reply including reasoning; otherwise replies are limited to 8,192 tokens. Models whose id starts with Qwen3.5 or a later Qwen3 version get `presence_penalty: 1.5`, the value their model cards recommend, unless a request sets its own; without it a quantized model can repeat its reasoning until it reaches the reply limit.
- The model is told when each message was sent, in the Host's time zone, which schedules also use; set the machine's time zone (or `TZ` for the service) to the user's.
- The Host offers the native `ox.*` functions (web fetch and search, browser, services, repositories, secrets, skills, schedules, conversations, providers, attachments and OCR); native iOS services are unavailable. Web pages run in headless Chromium installed for the pinned playwright-core (`bun node_modules/playwright-core/cli.js install chromium` from `apps/linux`; the deploy script does this). Chromium's sandbox needs unprivileged user namespaces, which Ubuntu 24.04 restricts, so the browser runs without it as the Host user; Host fetches and every browser request may only reach public addresses.
- PDF reading uses `pdftotext` (poppler-utils) and OCR uses `tesseract` when installed. Word, Excel, PowerPoint, OpenDocument and RTF files are read through LibreOffice (`soffice`), and `ox.media.renderPages` turns PDF and Office pages into images with `pdfinfo` and `pdftoppm`.
- Speech recognition, read aloud, image generation and video frames come from the separate media service in `apps/linux/media` on `127.0.0.1:9877` (`OPENOX_MEDIA_URL` overrides it). Without it the Host still runs; the composer hides the microphone, replies hide Read aloud, Settings shows the media features as not running and `ox.media.*` functions fail with an explicit message.
- Protocol tests serve fixture sites on loopback; list their origins in `OX_HOST_TEST_ORIGINS` (comma-separated) when starting a test Host. Never set it on a real Host.
- `apps/linux/deploy/install.sh` installs or updates a Git checkout in `~/openox` as the `openox-host` systemd user service, using the Bun version pinned in CI, installs Chromium, and restores the previous version if the new one does not become healthy. Run it on the machine, or the first time pipe it over SSH: `ssh <machine> 'bash -s -- --repo <url>' < apps/linux/deploy/install.sh`. `--model-url <url> --model-id <id>` makes a local OpenAI-compatible endpoint the default model; add `--model-images` when it accepts images. Without `--model-url` it ends by naming the model pack that fits the machine, unless that pack is already installed. Keep lingering enabled so the Host survives logout.
- `apps/linux/packs/pack.sh` runs a tested local model for the Host in Docker (with the NVIDIA Container Toolkit; on DGX OS Docker may need sudo). Each `apps/linux/packs/<pack>/pack.json` pins the engine image, the model's Hugging Face revision and the engine flags, and states the hardware it fits. `pack.sh list` and `pack.sh check <pack>` compare the machine with each pack; `pack.sh install <pack>` pulls the engine, downloads the model or checks a copy given with `--weights` (a folder of real files, such as one made with `hf download --local-dir`, not a Hugging Face cache snapshot whose files link outside it) against the pinned checksums, starts it on `127.0.0.1` and adds it to the Host: as the default model when no local machine is paired, otherwise as another local machine. `start`, `stop`, `status` and `remove` manage it afterwards; `start` also adds the model to the Host when the Host lacks it, a stopped pack stays stopped after a reboot, and `remove --purge` also deletes the weights it downloaded.
- `apps/linux/deploy/tailscale.sh --hostname <name> --tag tag:<name>` runs Tailscale in userspace mode as a user service without root and serves the Host over HTTPS in the tailnet. Userspace mode forwards tailnet connections to every loopback port, so first add an access rule that allows only port 443 to that tag and gives the tag no outbound access; a shared machine account can otherwise reach your other tailnet devices.

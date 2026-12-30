# LLH for Windows x64

[Download the ZIP](https://github.com/mhlaghari/lagharilabs-harness/releases/download/v0.6.0/LLH-Windows-x64.zip) and its [SHA-256 checksum](https://github.com/mhlaghari/lagharilabs-harness/releases/download/v0.6.0/LLH-Windows-x64.zip.sha256). Compare the checksum with `Get-FileHash .\LLH-Windows-x64.zip` before extracting.

The portable ZIP contains the small coding profile, LLH source for that profile, [Node.js 24.24.0 for Windows x64](https://nodejs.org/dist/v24.24.0/) and Pi 1.10.0. Use Windows Terminal. Extract the whole folder to a short path such as `C:\Tools\LLH`. Running a single file inside the ZIP will fail.

## First run

1. Install [Git for Windows](https://git-scm.com/download/win) with Git Bash. [Pi's Windows guide](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/windows.md) describes how it chooses Bash. If you use a custom install, set `$env:LLH_GIT_BIN` to its absolute `bin` folder containing `bash.exe`.
2. For a local model, install [Ollama for Windows](https://ollama.com/download/windows), start it and run `ollama pull qwen3.5:4b`. The model weights are a separate download. Set [Ollama's context length](https://docs.ollama.com/context-length) to 16,384 tokens if the machine has enough memory. Run `ollama ps` after the first prompt to check the effective context.
3. In PowerShell, run the following commands. Replace the example paths with your own. Run LLH from the project you want to work on.

```powershell
$llh = 'C:\Tools\LLH\bin'
& "$llh\setup.cmd"
& "$llh\doctor.cmd" --probe
Set-Location 'C:\Work\MyProject'
& "$llh\llh.cmd" small
```

The launchers scope changes to the child process. The ZIP uses `%LOCALAPPDATA%\LaghariLabs\LLH\agent` unless you set `PI_CODING_AGENT_DIR`. Setup leaves existing files in place. Your models, notes and sessions stay outside the extracted folder. Keep the agent directory private. Notes are stored in plaintext.

## Start a coding session

Try a small, checkable task. Run `/pace` to see progress, `/compact-now` to summarize a long session and `/pace resume` to continue a paused task. See the [small model guide](coding-workflow.md#small-models) for configuration.

## Choose a model or server

For a second setup, use a separate agent directory. Set it before setup, doctor and launch in the same PowerShell session.

```powershell
$env:PI_CODING_AGENT_DIR = "$env:LOCALAPPDATA\LaghariLabs\LLH\alternate"
& "$llh\setup.cmd" --model 'your-model-id' --base-url 'http://127.0.0.1:1234/v1' --context 8192
& "$llh\doctor.cmd"
& "$llh\llh.cmd" small
```

Use the model ID advertised by the OpenAI-compatible server. Keep the configured context at or below its actual capacity. The server must support tool calls. For authentication pass `--key-env OFFICE_MODEL_KEY` with the name of an environment variable available to LLH. Keep the value out of the command line.

A non-loopback server requires `--trust-endpoint`. That option treats the server as local for LLH, including automatic project memory. Use it only for a server approved for the code and notes you are working with. The diagnostic probe is limited to loopback.

## Check model capabilities and team commands

Set `$env:LLH_MODEL_ID = "qwen3.5:4b"` for the default Ollama example. Run `& "$llh\llh.cmd" model-check` to test text, tools and images. This command uses `LLH_MODEL_URL` and `LLH_MODEL_ID` independently of setup. Run `& "$llh\llh.cmd" room --help` for the [private team pilot](team.md). The room server runs separately.

## Troubleshooting

- Run `& "$llh\doctor.cmd"` from PowerShell so you can see the full output. Add `--probe` to check the local model list. If another terminal works, check that both use the same agent directory.
- Use `& "$llh\llh.cmd" --explain small` to inspect the active modules and configuration paths without starting the model. You can override Pi discovery with an absolute path to the Pi JavaScript CLI in `LLH_PI_ENTRY`.
- If your office blocks portable executables, use the approved software installation process. A source checkout needs Node.js 24 or newer and `npm install -g @earendil-works/pi-coding-agent@1.10.0`. Its launchers use the regular Pi agent directory unless you set `PI_CODING_AGENT_DIR`.
- Use a Git repository for `/map` and verification by file digest. Set project checks under `verify.commands` in `.pi/harness.json` only in a trusted project. Commands run under Git Bash and should be safe to repeat. The small profile omits shadow checkpoints and `/rewind`. Save a Git commit before important changes.
- The portable edition includes the small profile only. The Mac voice, phone integration, third-party extensions, workers and personal vault are outside this package.

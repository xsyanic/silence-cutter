# silence cutter

a powerful browser-based browser tool to remove silence from audio because I wasn't happy with the existing options

everything runs locally in your browser. no uploads, no server-side processing, and no external processing.

## usage

### use online

visit **https://silencecutter.syanic.org** and start using it immediately in your browser.

### run locally

1. download or clone this repository.
2. from the repository folder, start a local web server:

   ```sh
   python -m http.server 8000
   ```

3. open **http://localhost:8000** in a modern browser.
4. drop an audio file onto the page.
5. adjust the settings if needed.
6. preview the result.
7. export the trimmed audio.

The app uses JavaScript modules, so it must be served over HTTP rather than opened directly as a file.

### notes

- processing happens entirely in your browser.
- no files are uploaded anywhere.
- export is available as Final Cut Pro XML, WAV (16-bit PCM) and MP3 (192 kbps) formats.

## credits

this project was built with **[Claude Sonnet 5](https://www.anthropic.com/news/claude-sonnet-5)**.

i was trying out Claude and asked it to build a simple silence-cutting tool. it turned out better than i expected, so i decided to publish it instead of letting it sit on my drive.

if you're curious, here's the original conversation that started the project:

**claude chat:** https://claude.ai/share/1ed86dd3-d30c-48fa-9fd6-fb8e9f437b03

## license

MIT

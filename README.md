# Temby

A simple, touch-friendly Emby web player for the Tesla in-car browser.

- Plays the original file when the browser can handle it (no server work).
- For AC3 / EAC3 / DTS / TrueHD audio (the usual "no sound in the Tesla" cause), Emby copies the video untouched and converts only the audio to stereo AAC.

- Music tab: plays songs from a Navidrome server, downloads the next few songs ahead, and can ask for smaller MP3s instead of large FLAC files.
- Daily mixes: up to five playlists a day, each built around an artist you play a lot and similar artists in your library, plus songs you haven't heard lately.
- Theme button: switches the colors and size of the whole player.

To change colors, edit the themes in `themes.css`. Sizes and the font are at the top of `style.css`. Music settings (songs ahead, storage limit, MP3 quality) are at the top of `music.js`.

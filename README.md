# Choir Recorder

A phone web app for recording choir voice parts (Soprano, Alto, Tenor, Bass…) in small pieces over the original song, then joining the pieces seamlessly.

- **Song source:** a YouTube link (a start and end can be set inside long videos such as a full cantata) or an audio file.
- **Sections:** tap *Mark* at phrase starts while listening; record any section or range of sections.
- **Punch-in recording:** every take is placed on the song's timeline using the audio clock, so re-recording one section never shifts the rhythm. The newest take wins; joins get a 30 ms crossfade.
- **Headphone delay measurement**, per pair of headphones.
- **Export:** each voice alone, practice tracks (one voice loud, others soft, optionally with the song), full choir, as MP3 or WAV. Share or save.
- **Backups:** a single `.choir` file per song that can be restored on any phone.

Everything stays on the device (IndexedDB). No server, no account.

Open it at https://eltithecoder.github.io/choir-recorder/ and add it to the home screen.

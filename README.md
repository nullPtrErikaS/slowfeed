# Slowfeed

A calmer video feed. You open it and something good is already playing. You don't pick, you can't skip
right away, and when your time is up it stops.

## How it works

- **No choosing.** The app picks from channels you follow, topics you like, and videos you've shared into it.
  About 70% comes from what it knows you like and about 30% is new stuff it found for you (marked "New for you").
- **Skips are limited.** You get 3 per session (you can change this). The skip button only unlocks after
  2 minutes, or a quarter of the video if that's shorter. "New for you" videos and shorts get free skips,
  so trying new things doesn't cost you.
- **Sessions end.** Default is 45 minutes. When time's up, the current video finishes (up to 15 more minutes),
  then a few shorts play, then the feed closes for a 2-hour cooldown. Once a day you can hold a button for
  10 more minutes.
- **Each channel's best first.** The app looks at a channel's last 50 uploads and favors the ones that got far
  more views than that channel usually gets. A label on each video says why it was picked ("One of their best",
  "New upload", "New for you").
- **Video length builds up slowly.** By default the feed starts with videos 4 to 15 minutes long, and the longest
  allowed grows 5 minutes each week, up to 60. Change it in Settings → Video length. Videos you share in play at
  any length.
- **Steer it.** Tap the video to see **👍 More like this / 👎 Less like this**. In Settings, tap a channel's label
  to set it to ★ More or Less, and choose how much new stuff you want (less / normal / more).
- **It learns without asking much.** Watching to the end counts as "worth it" and skipping counts as "not for me."
  After long videos it asks once, quietly. Ignoring the question counts as a yes.
- **Your rules are locked.** Stricter changes apply right away. Looser ones start the next day.
- **Speed.** Tap the speed button (top right) to cycle 1x → 1.25x → 1.5x → 1.75x → 2x. It remembers your choice.
  The skip timer counts video time, so at 2x the 2-minute unlock takes 1 real minute.
- **Timeline.** Drag the line at the bottom to move around in a video. Rewinding always works. Jumping ahead
  follows the skip rules: it unlocks when the skip button does and needs a skip left (unless the video skips
  free). Dragging to the end, or jumping through most of a video, counts as a skip.
- **Ads.** The bottom-right corner is left open so you can always tap YouTube's own "Skip Ad" button. If an ad covers more,
  press and hold anywhere on the video to unlock YouTube's buttons for 8 seconds.
- **Your stats.** Settings → 📊 Your stats (or the link on the end screen): minutes per day for the last two
  weeks, how often you finished instead of skipped, 👍/👎 counts, top channels, and recently watched. Stored on
  your device for about 6 months. **Download backup** saves everything to a file; **Restore from a backup** loads it
  on another device or after a reset. The file includes your API key, so keep it private.
- **Leaving doesn't reset anything.** If you close the app mid-video, it picks up where you left off with the
  same skip count.

Everything runs on your phone. There's no AI and no server, so using it costs nothing.

## Setup

### 1. Get a YouTube API key (free, about 3 minutes)

1. Go to https://console.cloud.google.com and sign in with a Google account.
2. Create a project (any name).
3. Search for **YouTube Data API v3** and click **Enable**.
4. Go to **APIs & Services → Credentials → Create credentials → API key**. Copy it.
5. Recommended: click the key, and under **API restrictions** pick "YouTube Data API v3". Under
   **Application restrictions**, pick "Websites" and add your app's address (for example
   `https://YOUR-NAME.github.io/*`). Then the key only works from your app.

The free allowance is 10,000 units a day. Slowfeed normally uses a few hundred to two thousand.

### 2. Put it on your phone

The app has to be hosted on a website (any free static host works, like GitHub Pages).
Then, on your Samsung:

1. Open the app's link in **Chrome**.
2. Tap **⋮ → Add to Home screen → Install**.
3. Open it from your home screen, paste your key, and add some channels and topics.

After installing, Slowfeed shows up in the **Share** menu. In the YouTube app, tap **Share → Slowfeed** on any
video and it plays first next time you open Slowfeed. Share a channel link to follow that channel.

### 3. Close the escape hatch

The app can't stop you from opening YouTube or TikTok instead. On Samsung:
**Settings → Digital Wellbeing and parental controls → App timers**, and set YouTube and TikTok to a few minutes
a day. Or use **Modes** (Focus mode) to block them during the hours you'd normally scroll.

## Known limits

- If a video doesn't start by itself, tap "Tap to play" (phones sometimes block sound-on autoplay).
- YouTube may still show its own ads inside videos.
- After you update the files, the new version shows up the second time you open the app.
- Try it without a key: on the setup screen, tap "Try a demo feed first". Use **Settings → Reset everything**
  to switch to your real feed.

## Credits and legal

- **License:** © 2026 nullPtrErikaS. All rights reserved. You can look at this code, but you can't copy, reuse,
  or sell it without permission. See [LICENSE](LICENSE).
- **Research that inspired it:** Tam, K. Y. Y., & Inzlicht, M. (2024). *Fast-forward to boredom: How switching
  behavior on digital media makes people more bored.* Journal of Experimental Psychology: General.
- **YouTube:** Slowfeed uses YouTube API Services and YouTube's embedded player. By using Slowfeed you agree to the
  [YouTube Terms of Service](https://www.youtube.com/t/terms). See the
  [Google Privacy Policy](https://policies.google.com/privacy). YouTube is a trademark of Google LLC.
  Slowfeed is not affiliated with or endorsed by YouTube or Google.
- **Videos** belong to their creators. The demo feed includes open movies by the Blender Foundation
  (www.blender.org), released under Creative Commons Attribution licenses.
- **Privacy:** Slowfeed has no server and collects nothing. Your key, channels, rules, and history are stored only
  on your device.

## Files

| File | What it does |
| --- | --- |
| `index.html` | All the screens |
| `style.css` | Styling |
| `app.js` | Player, skips, session timer, cooldown, settings |
| `data.js` | Storage, YouTube API calls, discovery, and ranking |
| `sw.js` | Caches the app so it opens instantly |
| `manifest.webmanifest` | Makes it installable and adds it to the Share menu |

To run it on a computer: `python -m http.server 5173` in this folder, then open http://localhost:5173.

# meta-showandtell

Show someone what you are looking at, live, from your **Meta Ray-Ban Display** glasses, and talk it through with them.

- The glasses run a small app that streams the camera and microphone.
- The person watching opens a link on any **computer or phone**, sees the live video, and talks back (two-way audio).
- Everything is gated by a **24-character, case-sensitive alphanumeric key**. The key is checked by a **Cloudflare Worker**; it is never in the website's code.

## This This project is unofficial and not affiliated with Google, Meta, or Ray-Ban

> **Important:** Meta's web apps on the Ray-Ban Display currently cannot use the glasses' camera or
> microphone. To stream the **glasses camera**, use the Android app in [`android/`](android/README.md).
> The glasses web page in this project cannot capture video, but the same page works in a phone
> browser (it will share the phone's camera instead).

```
 Glasses app ──┐                         ┌── Viewer page (computer / phone)
 (camera+mic)  │   video + audio (P2P)   │   (video + mic)
               └─────────────────────────┘
        │  key → short-lived token                │
        └────────────►  Cloudflare Worker  ◄──────┘
                  (ACCESS_KEY variable + signaling)
```

Video and audio travel directly between the two devices (WebRTC). The Worker only checks the key and passes the connection setup messages.

## URLs for testing purposes

| Who | URL |
| --- | --- |
| Mobile Phone or Computer (you) | `https://scooterusa.github.io/meta-showandtell/?key=YOUR_KEY` |
| Viewer (using web browser) | `https://scooterusa.github.io/meta-showandtell/watch/?key=YOUR_KEY` |

The viewer page also accepts the key typed in by hand if the link has none. `?=KEY` and `?KEY` work too.

## One-time setup

### 1. Make a key

```sh
node -e "const c=require('crypto'),a='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';console.log(Array.from({length:24},()=>a[c.randomInt(62)]).join(''))"
```

### 2. Deploy the Worker

```sh
cd worker
npm install
npx wrangler login
npx wrangler secret put ACCESS_KEY      # paste the key from step 1
npx wrangler deploy
```

(Dashboard alternative: Workers & Pages → your Worker → Settings → Variables and Secrets → add `ACCESS_KEY` as a **Secret**.)

Note the Worker address it prints, like `https://meta-showandtell-auth.<you>.workers.dev`.
`ALLOWED_ORIGINS` in `worker/wrangler.jsonc` is already set to `https://scooterusa.github.io`. **If you are going to use this project you must change this entry before use.**

To change the key later: run `npx wrangler secret put ACCESS_KEY` again. Old links stop working immediately.

### 3. Publish the site

1. Push this folder to a GitHub repository named `meta-showandtell`.
2. Repo **Settings → Pages → Source: GitHub Actions**.
3. Repo **Settings → Secrets and variables → Actions → Variables**: add `API_BASE` = your Worker address from step 2.
4. Push to `main`. The included workflow builds and deploys.

### 4. Install the Android app

Follow [`android/README.md`](android/README.md) to put the glasses-camera app on your Android phone.

## Using it

1. Put on the glasses, open the app, choose **Start sharing**. Allow camera and microphone if asked.
2. Send the viewer link to your boss.
3. They tap **Join**, allow their microphone, and the video and audio connect.
4. **Mute** on the glasses silences your mic; the viewer sees a "Wearer's mic is muted" note. The viewer has Mic, Sound, Full screen and Leave controls.
5. **Stop sharing** turns the camera and mic off.

Up to 4 viewers can watch at once. Only one wearer can share at a time; starting on a second device replaces the first.

## Meta AI Developer Account Required
You must have a verified Meta AI Developer Account in order to use the app with the glasses, and developer mode must be enabled in your meta AI app for the glasses. 
You can setup your personal account by following the instructions here https://wearables.developer.meta.com/docs/develop/verification/


## Security notes
- The key is compared in constant time on the Worker. Anyone who guesses wrong 5 times from one address is locked out for 15 minutes.
- After the key check, devices use a signed token that expires in 12 hours. The token is sent as a WebSocket subprotocol, not in the URL.
- The Worker only accepts browser requests from `ALLOWED_ORIGINS`.
- **Anyone with the full link has the key.** Share it only with people you trust, and rotate it afterwards if the link leaked (a chat message or an email forwarded to others counts).
- The camera is on only between Start and Stop sharing, and the glasses screen shows a "Live" status the whole time.
- Think about what is in view. Screens, badges, documents and other people may be visible. Follow your company's rules about streaming.

## Connection problems behind strict firewalls

By default the app uses free public STUN servers, which works for most home, office and mobile networks. If a viewer is behind a very strict network, enable a relay (TURN) with Cloudflare Realtime TURN:

1. Cloudflare dashboard → Realtime → TURN → create a key.
2. `npx wrangler secret put TURN_KEY_ID` and `npx wrangler secret put TURN_KEY_API_TOKEN` (in `worker/`).

No code changes needed; the Worker then hands out short-lived relay credentials.

## Developing and testing

```sh
# Worker (needs worker/.dev.vars, see worker/.dev.vars.example)
cd worker && npm install && npm run dev
KEY=<your dev key> node test/smoke.mjs          # auth, throttle, signaling checks

# App
npm install
npm run dev                                      # uses http://127.0.0.1:8787 as the Worker
VITE_API_BASE=http://127.0.0.1:8787 npm run build && npm run preview -- --host 127.0.0.1 --port 4173
KEY=<your dev key> CHROME=<path to chrome> node test/e2e.mjs   # real two-browser call with fake camera/mic
```

Delete `worker/.wrangler` between runs if you want to clear local lockout state.

## Known limits

- The glasses send video to the phone over Bluetooth, which has limited room, so higher resolutions deliver fewer frames per second (often about 15 fps at High). The Android app has Low / Medium / High quality and 15 / 24 / 30 fps settings; Medium or Low at 30 fps gives the smoothest video, and the app shows what the glasses actually deliver. Video is sent on to viewers at up to about 4 Mbps.
- Web apps on the glasses cannot use the camera or microphone (Meta's current documentation lists both as unsupported), which is why the Android app exists.

## License

See [LICENSE](LICENSE). Short version: free to use and modify, never behind a paywall, credit the author with a link to the original repository, and don't pass it off as your own.

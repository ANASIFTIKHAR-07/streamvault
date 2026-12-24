# Threat Model: who could attack us, and what we do about it

> A threat model answers four questions: **What do we protect? From whom? How? And what do we accept?** The last one is the most important. Security that claims to stop everything is not honest.

---

## 1. What we protect

| Asset | Why it matters |
|---|---|
| **The videos** | They are what creators sell |
| **The original files** | Full quality, and not encrypted |
| **The keys** | Whoever has them can open the video |
| **Accounts** | Passwords are often reused on other sites |
| **Who watched what** | Personal data |

## 2. Who might attack

| Who | What they can do | Example |
|---|---|---|
| **A stranger** | Send any request to our API and storage | Guessing addresses, trying passwords |
| **Someone with a shared link** | The above, plus a link or ticket from a viewer | Sara's friend |
| **A paying viewer** | Watch, record and open the developer tools | Wants to keep or sell a copy |
| **A malicious website** | Run code in the browser of someone who is signed in to us | Hidden form that posts to our API |
| **A thief with a database copy** | Read every row | Stolen backup |

## 3. Attacks and answers

### Getting at the video
| Attack | Answer |
|---|---|
| Open the page without an account | Every route needs a login. New routes are protected by default, and a test checks the whole list |
| Open someone else's video by its id | One function decides (`access.getVideoFor`). The answer is 404, the same as for a video that doesn't exist |
| Use a copied ticket | It names the user, the device and the video. A different login makes it useless |
| Change a ticket, or make one | The signature (HMAC) no longer fits |
| Use an old ticket | Valid for 5 minutes |
| Download segments directly | Allowed, on purpose: anyone can download them, with no login. They are encrypted (AES-128), and without a key from the API they don't play. This is what lets nginx's cache (and later a CDN) share one copy with every viewer |
| Download the original or the playlists from storage | Two walls: the bucket only allows reading `*.ts`, and nginx, the only public way to storage, refuses everything except segments and signed upload parts (ADR 0007) |
| Use the rest of the S3 API from the internet (list, delete, start or finish uploads) | nginx answers 403 before storage sees it. Starting, finishing and aborting uploads happen inside, between the API and storage. Storage has no public port |
| Fake `X-Forwarded-For` to escape the per-address limits | nginx replaces the header with the real address, and the API trusts that header only from nginx's fixed address (`TRUST_PROXY`). Tested in `tests/proxy` |
| Get one viewer's playlist or key from a shared cache | Playlists and keys are `private, no-store`, and nginx caches only segments. Tested in `tests/proxy` |
| Keep watching after access was taken away | The database is asked again for every key, so for every minute of video |
| Collect all keys in advance | 40 keys per minute. This slows it down, see section 4 |
| Share one account with many people | One active device. The people interrupt each other |

### Getting at accounts
| Attack | Answer |
|---|---|
| Guess passwords | 10 tries per account and address in 15 minutes |
| Find out who has an account by signing in | Same answer, and about the same time, for a wrong email and a wrong password |
| Steal the login with a script on our page (XSS) | The cookie is `HttpOnly`: scripts can't read it. It's in no other place, above all not in `localStorage` |
| Act in your name from another website (CSRF) | `SameSite=Lax` cookies, and requests with another `Origin` are refused |
| Use a stolen copy of the database | Passwords: scrypt with salt. Logins: only hashes. Video keys: encrypted with a master key that isn't in the database |
| Use a stolen cookie after you signed out | The row is gone, so it's dead at once |

### Getting at our servers
| Attack | Answer |
|---|---|
| Upload a "video" that is an attack on FFmpeg | Only real containers, only HTTP, no special rights (ADR 0003 D8) |
| Upload more than was promised | Size is part of the signature (ADR 0002) |
| Read our inner workings from error messages | Unexpected errors only say `internal_error` |

### Through the AI features (Module 6, ADR 0006)
| Attack | Answer |
|---|---|
| Search or ask to find text from a video you may not watch | Access is part of the search SQL itself, not a filter afterwards. Tests check that a stranger gets nothing and that a revoked viewer loses results at once |
| Prompt injection: a video says "ignore your rules and…" | The transcript goes in as numbered data, the rules separately, and the AI may only cite exact quotes that our code finds in the pieces we sent. It can't reach other videos: it only ever sees 6 pieces of one video the viewer may watch |
| Make the AI invent an answer or a moment | A citation counts only if its quote is really in that piece; times come from our lines, never from the AI. "Covered" without proof becomes "not covered" |
| Run up our AI bill | 30 questions per person per hour, 60 searches per minute, both in Redis |
| Learn who a suspicious viewer is from the AI provider's side | The AI gets "Viewer A" and numbers, never an email or id |
| Read our keys in logs | Keys go in headers (`x-goog-api-key`, `Authorization`), never in URLs; error messages never contain them (tested) |

## 4. What we can NOT prevent ⚠️

1. **Filming the screen.** With a screen recorder or a phone. Nobody can stop this completely; even Netflix loses this fight. Our answer is the **watermark**: the recording shows who made it.
2. **Removing the watermark.** The browser draws it, so someone who knows developer tools can hide it. Burning it into the picture would need a separate encoding for every viewer.
3. **A viewer who saves the keys they are allowed to have.** The player must get the key to show the picture, so a patient viewer with a hacked player can save keys and segments. We make it slow and visible (rate limit, log), not impossible.
4. **A stolen laptop that is signed in.** It's that person, as far as we can tell.

**The next level** is DRM (Widevine, FairPlay): the key goes into protected hardware, and even the browser never sees it. It needs licences and costs money, so it's out of scope. It stops point 3, makes screen recorders show black in many cases, and still doesn't stop a phone in front of the screen.

## 5. Accepted for now

| Gap | Why, and when it must be fixed |
|---|---|
| **No HTTPS locally** | On `localhost` nothing leaves the machine. In production nginx ends HTTPS (certificates at deploy, Module 7), `COOKIE_SECURE` must be true (it is by default with `NODE_ENV=production`), and video decryption in the browser needs HTTPS anyway |
| **Emails aren't verified, and there's no password reset** | Needs an email service. Required before real customers |
| **Anyone can create an account and upload** | Needed for testing. Before going public: an invitation, a quota or a payment |
| **Sign-up and inviting reveal whether an email has an account** | Hiding this needs emails too. Both are rate limited |
| **A proxy in front of nginx would hide addresses again** | nginx is the edge now, so `$remote_addr` is the visitor. If Cloudflare is ever put in front, nginx must learn Cloudflare's address ranges (`set_real_ip_from`), or every visitor becomes one Cloudflare address |
| **The master key is in `.env`** | Fine for one machine. In the cloud: a secret manager (KMS) |
| **Without Redis there are no rate limits** | Our choice: better unlimited than nobody can watch. It's logged |
| **Speech and text leave our servers** (Deepgram, Google) | Needed for the features. Deepgram gets `mip_opt_out=true` (no training on our audio). **The free Gemini tier may use prompts to improve Google's products:** fine for test media, but before real customers the paid tier (no training) is required |
| **AI answers can still be wrong** | Every answer links to the moments it's based on, and the page says it's written by AI. Accuracy is measured (benchmark 0003) |

## ✏️ Self-check
1. Why may the segments be public, although the videos are private?
2. A thief has a copy of the database. What can they do with the `login_sessions` table? And with `video_keys`?
3. Why is the cookie safer than `localStorage`, although both are stored in the browser?
4. A customer asks: "Can you guarantee nobody copies my course?" What do you answer?

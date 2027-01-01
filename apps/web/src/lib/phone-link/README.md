# lib/phone-link

How the iPhone app talks to the Mac app, for mates that live on that Mac. No server and no account is between them.
Both apps read these files, so the two ends cannot drift apart. As in `lib/mate-chat`, a file here imports nothing at run time but another file
in this folder; each app hands in its own cryptography (`Primitives` in `noise.ts`).

- `protocol.ts`: the address in the QR code, the messages, and what a phone may ask for.
- `noise.ts`: the encryption, `Noise_IK_25519_ChaChaPoly_SHA256` of the Noise Protocol Framework (https://noiseprotocol.org/noise.html).

## One connection

1. The phone opens `ws://<host>:<port>/phone`. The WebSocket is not encrypted; everything in it is, and every frame is binary.
2. The phone's first frame is the first handshake message. It knows the Mac's public key from the QR code. The payload is a `Hello`.
3. The Mac answers with the second one. The payload is a `Welcome`.
4. From then on each frame is one encrypted JSON message. The phone's first one is `{ t: "ready" }`. Before that arrived the Mac does nothing for
   it and shows nobody anything: a first frame can be recorded and sent again by somebody else, who then cannot write a second.

## Newer and older

`VERSION` stays as it is while either end can do without what is new. A mate in the Mac's state says what can be done with it there (`photos`,
`model`), and a phone offers nothing that is not said. An older phone does not look at these, and an older Mac does not say them.

A photo is one frame of its own (`photo`), before the `send` that names its key. The text of the message says where it was put (`withPhotos`).

## Who is let in

A phone is known by its public key. A new one has to bring the code of the QR code that is on the Mac's screen, which works once and for a few
minutes, and then waits (`"waiting"`) until the person allows it on the Mac (`{ t: "allowed" }`).

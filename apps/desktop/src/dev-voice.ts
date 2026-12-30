// The far end of a call, for the screens in a plain browser. Only dev-api.ts loads this, which only `vite` does: the built app has none of it.
// It says nothing by itself; `window.devVoice` does what the voice would:
//   devVoice.fire({ type: "session.input_transcript.delta", delta: "Hello" })   devVoice.volume(0.5)   devVoice.log (what the call told it)
export async function openCall(_mateId: string | null, { sdp }: { sdp: string }) {
  const pc = new RTCPeerConnection(), ctx = new AudioContext(), tone = ctx.createOscillator(), volume = ctx.createGain(), out = ctx.createMediaStreamDestination(), log: unknown[] = [];
  volume.gain.value = 0;
  tone.connect(volume).connect(out);
  tone.start();
  pc.ondatachannel = ({ channel }) => {
    const fire = (event: unknown) => channel.send(JSON.stringify(event));
    channel.onmessage = ({ data }) => { log.push(JSON.parse(data)); };
    channel.onopen = () => fire({ type: "session.started" });
    channel.onclose = () => { pc.close(); void ctx.close(); };
    Object.assign(window, { devVoice: { fire, log, volume: (v: number) => { volume.gain.value = v; } } });
  };
  await pc.setRemoteDescription({ type: "offer", sdp });
  pc.addTrack(out.stream.getAudioTracks()[0], out.stream);
  await pc.setLocalDescription(await pc.createAnswer());
  await new Promise<void>((done) => { if (pc.iceGatheringState === "complete") done(); else pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === "complete") done(); }; });
  return { sdp: pc.localDescription!.sdp };
}

// adb reverse from the specs, which have no adb of their own: they share the emulator container's
// network (compose.yml), so they reach its adb server on 127.0.0.1:5037 and speak its protocol, a
// request as four hex digits of length and the text, answered OKAY or FAIL and a reason.
import { connect } from 'node:net';

const HOST = process.env.E2E_ADB_HOST ?? '127.0.0.1';
const PORT = Number(process.env.E2E_ADB_PORT ?? 5037);
/** The one emulator in CI; a serial for a run against a phone of your choosing. */
const TRANSPORT = process.env.ANDROID_SERIAL
  ? `host:transport:${process.env.ANDROID_SERIAL}`
  : 'host:transport-any';

const framed = (request: string) => request.length.toString(16).padStart(4, '0') + request;

/** Sends the transport, then `request`, on one connection; resolves once both are answered OKAY. */
function onDevice(request: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect(PORT, HOST);
    let answered = '';
    let okays = 0;
    const done = (error?: Error) => {
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    socket.setTimeout(10_000, () => done(new Error(`adb did not answer "${request}"`)));
    socket.on('error', (error) => done(error));
    socket.on('connect', () => socket.write(framed(TRANSPORT)));
    socket.on('data', (chunk) => {
      answered += chunk.toString('latin1');
      while (answered.length >= 4) {
        const status = answered.slice(0, 4);
        if (status === 'FAIL') {
          done(new Error(`adb refused "${request}": ${answered.slice(8)}`));
          return;
        }
        if (status !== 'OKAY') {
          done(new Error(`adb answered "${answered}" to "${request}"`));
          return;
        }
        answered = answered.slice(4);
        okays += 1;
        if (okays === 1) socket.write(framed(request));
        else {
          done();
          return;
        }
      }
    });
  });
}

/** The phone's localhost:`port` reaches this side's localhost:`port`. */
export const reverse = (port: number) => onDevice(`reverse:forward:tcp:${port};tcp:${port}`);

/** The phone's localhost:`port` refuses connections again. */
export const unreverse = (port: number) => onDevice(`reverse:killforward:tcp:${port}`);

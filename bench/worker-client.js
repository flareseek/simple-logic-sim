import SimulationWorker from '../web/worker.ts?worker';
import { decodeResult, encodeRequest } from '../web/simulation';

// One outstanding command at a time, as in a stepped simulation.
export function openSimulator() {
  const worker = new SimulationWorker();
  let id = 0;
  let resolve, reject, timeout;
  let fatalError;
  worker.onmessage = ({ data }) => {
    if (!resolve || data.id !== id) return;
    clearTimeout(timeout);
    resolve(data);
    resolve = reject = undefined;
  };
  worker.onerror = event => {
    fatalError = new Error(event.message || 'Simulation worker failed to start');
    clearTimeout(timeout);
    reject?.(fatalError);
    resolve = reject = undefined;
  };
  return {
    request(command) {
      if (fatalError) throw fatalError;
      if (resolve) throw new Error('Concurrent benchmark worker requests');
      const reply = new Promise((yes, no) => { resolve = yes; reject = no; });
      timeout = setTimeout(() => {
        fatalError = new Error('Timed out waiting for Worker command ' + command.op);
        reject(fatalError);
        resolve = reject = undefined;
      }, 120_000);
      worker.postMessage(encodeRequest(++id, command));
      return reply.then(decodeResult);
    },
    close() { clearTimeout(timeout); worker.terminate(); },
  };
}

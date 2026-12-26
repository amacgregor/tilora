import { parentPort, workerData } from 'node:worker_threads';
import { unpackVerifiedPackage } from './crx-package';
const { file, dest, id } = workerData as { file: string; dest: string; id: string };
void unpackVerifiedPackage(file, dest, id).then(version => parentPort?.postMessage(version));

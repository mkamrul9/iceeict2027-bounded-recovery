// One-step application-payload selector; no claim of global protocol novelty.
export function chooseTransport({ n, estimatedActive, snapshotBytes, deltaBytes, hintBytes }) {
  const deltaCost = n * deltaBytes;
  const pullCost = n * hintBytes + estimatedActive * snapshotBytes;
  return { choice: deltaCost <= pullCost ? 'delta' : 'pull', deltaCost, pullCost };
}

export function payloadRegretBound(snapshotBytes, estimatedActive, actualActive) {
  return snapshotBytes * Math.abs(estimatedActive - actualActive);
}

> Verified by Claude: #2 confirmed (engine.ts addModule failure leaks AudioContext). #1 plausible (close does not await init/pushing). #3 FALSE: finish() chain ends in .catch at stem-cache-session.ts:384. #4, #5 not verified.

# Bug Review

## 1. Separator close races initialization, queued pushes, and runner release
- **File:line:** `apps/extension/src/separation/separator.worker.ts:62-156`
- **What goes wrong:** `close` marks the worker closed, waits for `runner.release()`, and only then closes the worker scope. It does not wait for or cancel `init`, queued `pushing` work, or an in-flight `flush`. `init(command)` can therefore finish after close and recreate/assign `runner`/`separator`, while a queued chunk or flush can run concurrently with `runner.release()`. If `runner.release()` rejects, the `void`-started async IIFE has no rejection handler, so the rejection is unhandled after `scope.close()` runs in `finally`.
- **Concrete trigger:** The user closes/kills the offscreen engine while the model is still initializing or while several chunk pushes are queued. A close message arrives first, `release()` starts, then `init` resolves or the chain reaches `live.push()`/`live.flush()`; the GPU/ONNX session is released while work is still using it. Alternatively, a backend's `release()` throws, producing an unhandled promise rejection.
- **Suggested fix:** Make close a serialized cancellation phase: set closed, await the existing `pushing` chain and any in-progress `init`, reject/cancel new work, release exactly once, and then close. Clear `runner`/`separator` before release and guard `init` completion from posting state after cancellation. Add an explicit `.catch`/`finally` for any close error.
- **Confidence:** High

## 2. Startup failures can leave the engine `AudioContext` running
- **File:line:** `apps/extension/src/offscreen/engine.ts:507-512`
- **What goes wrong:** `startEngine()` constructs and starts from a new `AudioContext`, adds a worklet module, creates an `AudioWorkletNode`, and later initializes the pitch worklet. The worklet-module add and subsequent player/setup operations occur outside any cleanup that closes `context`. Only the pitch-worklet setup has a catch that closes it. A rejection or throw earlier or in another graph-construction step escapes `startEngine()` without closing or disconnecting the context.
- **Concrete trigger:** `audioWorklet.addModule(options.playbackWorkletUrl)` fails because the packed worklet URL is unavailable, or `new AudioWorkletNode(...)`/graph setup throws after the context has been created. The engine promise rejects, but the offscreen document retains a live `AudioContext` until document teardown or garbage collection.
- **Suggested fix:** Wrap the whole post-construction setup in `try/catch`, disconnect constructed nodes, stop/terminate workers and player port if any, dispose the microphone desk if created, and always `await context.close()` before rethrowing.
- **Confidence:** High

## 3. Cache finalization can reject an intentionally nonthrowing session
- **File:line:** `apps/extension/src/offscreen/stem-cache-session.ts:349-355`
- **What goes wrong:** `finish()` is documented and intended to never reject, and `appendBlock()`/writer creation are already normalized to `null` plus an error status. However, `finish()` directly awaits `writer.finish()` with no surrounding `.catch` or call to `this.fail()`. Disk/encoder failure at finalization makes `this.finished` reject, despite callers using `void cacheSession.finish()` and without attaching a rejection handler. A later `duetEntryKey()` also awaits the rejected `finished` promise.
- **Concrete trigger:** All stem blocks append successfully, but the final OPFS encoder/finish or metadata write fails. The cache remains in `writing` status and its promise rejection becomes unhandled; in the engine, the cache caller does not report or clear the cache failure.
- **Suggested fix:** Wrap the entire finalization body in a rejection handler that calls `this.fail(...)`, aborts the writer, and resolves `null`; attach a catch at every caller that intentionally discards the returned promise.
- **Confidence:** High

## 4. Recording timeout can drop final `dataavailable` chunks
- **File:line:** `apps/extension/src/offscreen/mic-room.ts:276-281`, `apps/extension/src/offscreen/mic-room.ts:389-407`
- **What goes wrong:** `stopRecording()` waits two seconds for `onstop`, then calls `finishRecording()` even if the recorder later reports a final data chunk. `finishRecording()` clears `this.chunks`, creates the download, sets `this.recorder = null`, and releases the microphone. The recorder's later `ondataavailable` handler can still append into `this.chunks`, but `onstop` finds no recorder and does nothing, so the chunk is never saved.
- **Concrete trigger:** A take is stopped on a slow or throttled Chrome background page. `recorder.requestData()` or `recorder.stop()` has not delivered the final chunk within 2 seconds; the timeout finalizes an empty/partial take, then the delayed `dataavailable` arrives after `this.recorder` was cleared.
- **Suggested fix:** Do not discard the recorder on timeout. Keep an explicit finalization deadline and wait for `ondataavailable`/`onstop`, or if timing out, call `finishRecording` only after an additional guard that recognizes whether new chunks arrived; never allow late `ondataavailable` to append after the final blob and object URL have been built.
- **Confidence:** Medium

## 5. Helper separation cannot be cancelled and continues network/decoding work
- **File:line:** `apps/extension/src/offscreen/helper-stems.ts:32-75`
- **What goes wrong:** `closed` suppresses helper messages, but `close`/`terminate()` does not cancel the outstanding fetches or decoding promises. While polling for 202, close is checked only after a wait. Once the helper returns 200, `readStems()` still fetches and decodes every stem even if close arrived, and `flush()` can later run `sendBlocks()` against an already cancelled session.
- **Concrete trigger:** The user closes or starts a new engine while helper polling is in progress or while stem files are downloading. `postMessage({type:'close'})` sets `closed = true`, but fetch/`arrayBuffer()`/`decodeStereo()` continue; polling may continue through multiple 202 responses, and all fetched buffers remain alive until the promises finish.
- **Suggested fix:** Store an `AbortController` for the helper request chain and abort it on close/terminate. Guard after each fetch/decode and before stem-loop continuation; make polling responsive to close rather than waiting the full interval.
- **Confidence:** High

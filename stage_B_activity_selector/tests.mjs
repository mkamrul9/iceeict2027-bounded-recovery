import test from 'node:test';import assert from 'node:assert/strict';
import {createBoard,installBlob,installSnapshot} from './protocol.mjs';
test('extension snapshot calibration for all text fractions',()=>{for(const rho of [.01,.25,.9]){const s=createBoard(50,1001,rho);assert.equal(Buffer.byteLength(JSON.stringify(s)),51200);assert.equal(s.blob.length,Math.floor(51200*rho));}});
test('extension delta guard handles duplicates, gaps and snapshot fallback',()=>{
 const c={state:createBoard(50,1001,.25)};assert.equal(installBlob(c,{v:2,blob:'changed'}),'installed');assert.equal(installBlob(c,{v:2,blob:'old'}),'ignored');assert.equal(c.state.blob,'changed');
 assert.equal(installBlob(c,{v:4,blob:'missing base'}),'gap');assert.equal(c.state.version,2);assert.equal(installSnapshot(c,{...c.state,version:4,blob:'recovered'},4),true);assert.equal(c.state.version,4);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {capture} = require('../plugin/com.rabbitfire.musicgenerator/lib/scene');

test('An In/Out selection yields five ordered stills without moving the playhead', async () => {
  const timeline = {
    GetStartFrame: () => 90000,
    GetEndFrame: () => 120000,
    GetMarkInOut: () => ({video: {in: 100, out: 599}, audio: {in: 0, out: 299}}),
    ExportFrame: async (offset, options) => {
      assert.equal(options.outputType,'encodedString');
      assert.equal(options.encodedImageFormat,'jpg');
      assert.equal(options.maxDimension,512);
      return {success:true, data:'frame '+offset};
    }
  };
  assert.deepEqual(await capture(timeline, 5), ['frame 150','frame 250','frame 350','frame 450','frame 550']);
});

test('One-frame selections and repeated identical pictures count only once', async () => {
  const timeline = {
    GetMarkInOut: () => ({video: {in:74, out:74}}),
    ExportFrame: async offset => ({success:true,data:'frame '+offset}),
  };
  assert.deepEqual(await capture(timeline,5), ['frame 74']);
  timeline.GetMarkInOut = () => ({video:{in:0,out:120}});
  timeline.ExportFrame = async () => ({success:true,data:'static scene'});
  assert.deepEqual(await capture(timeline,5), ['static scene']);
});

test('Without a complete video range the frame at the playhead is enough', async () => {
  const timeline = {
    GetMarkInOut: () => ({audio:{in:0,out:1200}, video:{in:110}}),
    GetStartFrame: () => 90000,
    GetEndFrame: () => 92400,
    GetCurrentTimecode: () => '01:00:02:12',
    GetSetting: () => '25',
    ExportFrame: async offset => ({success:true,data:'frame '+offset}),
  };
  assert.deepEqual(await capture(timeline,5), ['frame 62']);
  timeline.GetMarkInOut = () => ({});
  timeline.GetStartFrame = () => 107892;
  timeline.GetEndFrame = () => 108992;
  timeline.GetCurrentTimecode = () => '01:00:03;00';
  timeline.GetSetting = () => '29.97 DF';
  assert.deepEqual(await capture(timeline,1), ['frame 90']);
});

test('Export errors and missing support are visible and never return a partial set', async () => {
  const timeline = {GetMarkInOut: () => ({video:{in:0,out:120}})};
  await assert.rejects(capture(timeline,2), /ExportFrame/);
  timeline.ExportFrame = async offset => offset < 60 ? {success:true,data:'first'} : {success:false,error:'failed'};
  await assert.rejects(capture(timeline,2), /Export/);
  timeline.ExportFrame = async () => ({success:true,data:'A'.repeat(131073)});
  await assert.rejects(capture(timeline,2), /groß/);
  await assert.rejects(capture(timeline,6), /1–5/);
});

test('Tempo and meter go to generation only if supported by the active model', async () => {
  const workflow = require('../plugin/com.rabbitfire.musicgenerator/lib/workflow');
  const sent = [];
  const client = {
    init: async () => {},
    rpc: async () => ({tools: [{name:'generate_music',inputSchema: {properties: {prompt:{},bpm:{},timesignature:{}}}}]}),
    callTool: async (name, args) => {
      assert.equal(name,'generate_music');
      sent.push(args);
      throw new Error('test boundary');
    }
  };
  for (const limits of [{bpm:true,advanced:true},{bpm:false,advanced:false}]) {
    const input = {prompt:'Warm strings', bpm:84, timesignature:'3', limits};
    await assert.rejects(workflow.run(client,input,()=>{}), /test boundary/);
  }
  assert.deepEqual(sent, [{prompt:'Warm strings',bpm:84,timesignature:'3'},{prompt:'Warm strings'}]);
});

test('If the server lacks vision support no images are captured', async () => {
  const { suggest } = require('../plugin/com.rabbitfire.musicgenerator/lib/scene-score');
  const client = {
    init: async () => {},
    url: 'http://127.0.0.1:32123/mcp',
    rpc: async (method) => {
      assert.equal(method,'tools/list');
      return {tools:[{name:'generate_music'}]};
    },
  };
  const timeline = { ExportFrame() { assert.fail('Unexpected frame read'); } };
  await assert.rejects(suggest(client,timeline,5), /Bildanalyse/);
});

test('Images stay local even when a remote MCP endpoint is configured for other tools', async () => {
  const { suggest } = require('../plugin/com.rabbitfire.musicgenerator/lib/scene-score');
  const client = {
    url: 'https://music.example.invalid/mcp',
    init() { assert.fail('Unexpected MCP request'); },
  };
  await assert.rejects(suggest(client,{},5), /lokal/);
});

test('Preview duration follows video marks and a playhead still stays a short preview', async () => {
  const { plan } = require('../plugin/com.rabbitfire.musicgenerator/lib/scene');
  const limits = {minDuration:10,maxDuration:600};
  const timeline = {
    ExportFrame: async () => ({success:true,data:"frame"}),
    GetSetting: () => '25',
    GetUniqueId: () => 'timeline-1',
    GetStartFrame: () => 90000,
    GetEndFrame: () => 170000,
    GetCurrentTimecode: () => '01:00:02:12',
    GetMarkInOut: () => ({video:{in:100,out:599},audio:{in:101,out:230}}),
  };
  const marked = await plan(timeline,limits);
  assert.equal(marked.duration,23);
  timeline.GetMarkInOut = () => ({});
  const single = await plan(timeline,limits);
  assert.equal(single.duration,20);
  assert.notEqual(marked.key,single.key);
  timeline.GetUniqueId = () => 'timeline-2';
  assert.notEqual((await plan(timeline,limits)).key,single.key);
});

test('Installation and activation are checked before Resolve exports a single pixel', async () => {
  const { suggest } = require('../plugin/com.rabbitfire.musicgenerator/lib/scene-score');
  let exports = 0;
  const timeline = {
    GetMarkInOut: () => ({ video: { in: 1, out: 20 } }),
    ExportFrame: () => { exports++; return { success: true, data: 'unexpected' }; },
  };
  for (const model of [null, { enabled: false, verified: true, runtime_available: true },
    { enabled: true, verified: false, runtime_available: true },
    { enabled: true, verified: true, runtime_available: false }]) {
    const client = {
      url: 'http://127.0.0.1:32123/mcp',
      init: async () => {},
      rpc: async () => ({ tools: [{ name: 'suggest_music_from_images' }] }),
      callTool: async name => {
        if (name === 'list_models') return { vision_model: model };
        if (name === 'get_context') return { status: { ready: true } };
        assert.fail('Unexpected tool call ' + name);
      },
    };
    await assert.rejects(suggest(client, timeline, 5), /Bildanalyse|Musik aus Bildern/);
  }
  assert.equal(exports, 0);
});

test('The plugin retries oversized JPEGs at smaller dimensions and checks cancellation before every export', async () => {
  const tried = [];
  const timeline = {
    GetMarkInOut: () => ({ video: { in: 0, out: 99 } }),
    ExportFrame: async (pos, { maxDimension }) => {
      tried.push([pos, maxDimension]);
      return { success: true, data: maxDimension === 512 ? 'A'.repeat(131073) : 'jpeg' };
    },
  };
  assert.deepEqual(await capture(timeline, 1), ['jpeg']);
  assert.deepEqual(tried, [[50, 512], [50, 384]]);
  tried.length = 0;
  await assert.rejects(capture(timeline, 5, undefined, () => tried.length === 2), /abgebrochen/);
  assert.equal(tried.length, 2);
});

test('Image analysis sends a single bounded sequence, returns two musical ideas and never queues a song', async () => {
  const { suggest } = require('../plugin/com.rabbitfire.musicgenerator/lib/scene-score');
  const submitted = [];
  let stop = false;
  const options = { min_duration: 10, max_duration: 600, instrumental: true, prompt: true, advanced: true };
  const timeline = {
    GetMarkInOut: () => ({ video: { in: 100, out: 599 } }),
    GetUniqueId: () => 'timeline',
    GetSetting: () => 25,
    GetStartFrame: () => 90000,
    GetEndFrame: () => 90777,
    ExportFrame: async n => ({ success: true, data: 'frame-' + n }),
  };
  const client = {
    url: 'http://127.0.0.1:32123/mcp',
    init: async () => {},
    rpc: async () => ({ tools: [{ name: 'suggest_music_from_images' }] }),
    callTool: async (name, args) => {
      if (name === 'list_models') return {
        selection: { provider: 'ace-step' },
        vision_model: { enabled: true, verified: true, runtime_available: true },
      };
      if (name === 'get_context') return { status: { ready: true }, policy: { capabilities: options } };
      submitted.push([name, args]);
      if (name === 'suggest_music_from_images') return { operation_id: 'analysis' };
      if (name === 'get_operations') {
        const ideas = ['folk', 'trip hop'].map(style => ({
          style, prompt: 'instrumental', bpm: 115, timesignature: '3', extra: 'private',
        }));
        return { operations: [{ operation_id: 'analysis', status: 'completed', result: { suggestions: ideas } }] };
      }
      if (name === 'cancel_job') return {};
      assert.fail('Unexpected tool call ' + name);
    },
  };
  const result = await suggest(client, timeline, 2);
  assert.deepEqual(submitted, [
    ['suggest_music_from_images', { frames: ['frame-225', 'frame-475'], duration: 23 }],
    ['get_operations', { operation_id: 'analysis' }],
  ]);
  assert.equal(result.ideas.length, 2);
  assert.equal(result.framesUsed, 2);
  assert(!JSON.stringify(result).includes('private'));
  assert(!JSON.stringify(result).includes('frame-'));
  const invoke = client.callTool;
  client.callTool = async (name, args) => {
    if (name === 'suggest_music_from_images') stop = true;
    return invoke(name, args);
  };
  await assert.rejects(suggest(client, timeline, 1, () => stop), /abgebrochen/);
  assert.deepEqual(submitted.at(-1), ['cancel_job', { target: 'operation', id: 'analysis' }]);
});

test('Switching the connection cannot reuse the previous server’s tempo and meter fields', async () => {
  const { run } = require('../plugin/com.rabbitfire.musicgenerator/lib/workflow');
  const sent = [];
  const submit = async properties => {
    const client = {
      init: async () => {},
      rpc: async () => ({ tools: [{ name: 'generate_music', inputSchema: { properties } }] }),
      callTool: async (_name, args) => { sent.push(args); throw new Error('test boundary'); },
    };
    const request = { prompt: 'Piano', bpm: 86, timesignature: '3', limits: { bpm: true, advanced: true } };
    await assert.rejects(run(client, request, () => {}), /test boundary/);
  };
  await submit({ prompt: {}, bpm: {}, timesignature: {} });
  await submit({ prompt: {} });
  assert.deepEqual(sent, [{ prompt: 'Piano', bpm: 86, timesignature: '3' }, { prompt: 'Piano' }]);
});

test('Sound effects and unavailable profiles cannot start scene analysis', () => {
  const { unavailable } = require('../plugin/com.rabbitfire.musicgenerator/lib/scene-score');
  const client = { url: 'http://127.0.0.1:32123/mcp' };
  const state = {
    ready: true,
    vision: { enabled: true, verified: true, runtime_available: true },
    limits: { prompt: true, instrumental: true, outputKind: 'audio' },
    profileAvailable: true,
    selection: { provider: 'ace-step', synthesis: 'music' },
  };
  assert.equal(unavailable(client, state), null);
  assert.match(unavailable(client, { ...state, profileAvailable: false }), /Instrumentalmodell/);
  const selection = { synthesis: 'stable-audio-3-small-sfx-f16.gguf' };
  assert.match(unavailable(client, { ...state, selection }), /Instrumentalmodell/);
});

test('Scene analysis needs the selected music profile in the verified inventory, regardless of key order', async () => {
  const { inspect } = require('../plugin/com.rabbitfire.musicgenerator/lib/workflow');
  const { unavailable } = require('../plugin/com.rabbitfire.musicgenerator/lib/scene-score');
  const profiles = [];
  const selection = { synthesis: 'music', language: 'text', provider: 'ace-step' };
  const client = {
    url: 'http://127.0.0.1:32123/mcp',
    callTool: async name => name === 'list_models'
      ? { selection, profiles, vision_model: { enabled: true, verified: true, runtime_available: true } }
      : { status: { ready: true }, capabilities: { min_duration: 5, max_duration: 120, prompt: true, instrumental: true } },
  };
  assert.match(unavailable(client, await inspect(client)), /Instrumentalmodell/);
  profiles.push({ name: 'Installed', selection: { provider: 'ace-step', language: 'text', synthesis: 'music' } });
  assert.equal(unavailable(client, await inspect(client)), null);
});

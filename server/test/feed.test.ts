import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { feedMuted, feedShape, jsonMessage, withMute } from '../../shared/feed.ts';

test('two lines with different numbers and ids are the same message', () => {
  assert.equal(feedShape('sonarr', 'Import failed for episode 1234 after 3.5s'), feedShape('sonarr', 'Import failed for episode 98 after 12s'));
  assert.equal(feedShape('immich', 'job 3f9a2c1d0b failed: "a.jpg"'), feedShape('immich', 'job 77aa00bb11 failed: "b.jpg"'));
  assert.notEqual(feedShape('sonarr', 'Import failed'), feedShape('radarr', 'Import failed'), 'the container is part of it');
});

test('a container mute quiets all of it; a message mute only that message', () => {
  const at = 1;
  let mutes = withMute([], { who: 'sonarr', shape: feedShape('sonarr', 'Import failed for 12'), sample: 'Import failed for 12' }, true, at);
  assert.ok(feedMuted(mutes, 'sonarr', 'Import failed for 99'));
  assert.ok(!feedMuted(mutes, 'sonarr', 'Disk is slow'));
  assert.ok(!feedMuted(mutes, 'radarr', 'Import failed for 12'));
  assert.equal(mutes[0].sample, 'Import failed for 12');

  mutes = withMute(mutes, { who: 'sonarr' }, true, at);
  assert.equal(mutes.length, 1, "the container mute takes the place of that container's message mutes");
  assert.ok(feedMuted(mutes, 'sonarr', 'Disk is slow'));

  mutes = withMute(mutes, { who: 'sonarr' }, true, at);
  assert.equal(mutes.length, 1, 'muting twice keeps one');
  mutes = withMute(mutes, { who: 'sonarr' }, false, at);
  assert.deepEqual(mutes, []);
  assert.ok(!feedMuted(undefined, 'sonarr', 'anything'));
});

test("a JSON log line's message and error, and nothing for a line that isn't one", () => {
  assert.equal(jsonMessage('{"level":"warn","message":"Failed to lookup book","error":"404"}'), 'Failed to lookup book: 404');
  assert.equal(jsonMessage('{"msg":"dial failed"}'), 'dial failed');
  assert.equal(jsonMessage('{"level":"warn","book_id":"8'), undefined, 'cut short');
  assert.equal(jsonMessage('{"level":"warn"}'), undefined);
  assert.equal(jsonMessage('plain text'), undefined);
});

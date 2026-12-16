<script lang="ts">
  import { getSession, songNumber } from '../lib/session.svelte.ts';
  import { formatDuration } from '../lib/midi.ts';

  const session = getSession();

  const sfxCount = $derived(session.songs.filter((s) => s.source === 'sfx').length);
  const count = $derived.by(() => {
    const n = session.songs.length;
    if (!n) return '';
    return sfxCount ? `${n - sfxCount} + ${sfxCount} SFX` : `${n}`;
  });
  const emptyText = $derived(
    { idle: 'Load a ROM to view tracks.', loading: 'Reading tracks…', failed: 'Unable to read tracks from current ROM.' }[session.tracksStatus],
  );
  const canExport = $derived(session.songs.length > 0 && !session.busy);

  const entryOf = (label: string) => label.split(' ', 1)[0];
</script>

{#snippet statCell(text: string, title: string)}
  <td class="mono num" {title}>{text}</td>
{/snippet}

<section class="panel wide" id="tracks-panel">
  <div class="tracks-head">
    <h2>Tracks <span class="count">{count}</span></h2>
    <div class="actions">
      <button disabled={!canExport} onclick={() => session.exportAll('midi')}>Export all as MIDI (.zip)</button>
      <button class="secondary" disabled={!canExport} onclick={() => session.exportAll('raw')}>Export all raw (.zip)</button>
    </div>
  </div>

  {#if session.progress}
    {@const { done, total } = session.progress}
    <div class="progress">
      <div id="progress-bar" style:width="{(done / total) * 100}%"></div>
      <span id="progress-text">Exporting {Math.min(done + 1, total)} of {total}…</span>
    </div>
  {/if}

  <div class="table-wrap">
    <table id="tracks">
      <thead>
        <tr>
          <th>#</th>
          <th>Entry</th>
          <th class="num" title="Length of the raw MIDI data in minutes/seconds">Raw Length</th>
          <th class="num" title="Number of instruments used in MIDI file">Instruments</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {#each session.songs as song (`${song.source}:${song.index}`)}
          <tr class={{ sfx: song.source === 'sfx' }}>
            <td class="mono">{songNumber(song.index)}</td>
            <td class="mono dim">
              {#if song.source === 'sfx'}<span class="tag">SFX</span>{/if}
              {entryOf(song.label)}
            </td>
            {#if song.stats === 'pending'}
              {@render statCell('…', 'Reading…')}
              {@render statCell('…', 'Reading…')}
            {:else if song.stats === 'none'}
              {@render statCell('—', 'No MIDI output for this entry')}
              {@render statCell('—', 'No MIDI output for this entry')}
            {:else}
              {@render statCell(formatDuration(song.stats.seconds), `${song.stats.ticks} ticks`)}
              {@render statCell(String(song.stats.instruments), '')}
            {/if}
            <td class="row-actions">
              <button disabled={session.busy} onclick={() => session.exportOne(song, 'midi')}>MIDI</button>
              <button class="secondary" disabled={session.busy} onclick={() => session.exportOne(song, 'raw')}>Raw</button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
    {#if !session.songs.length}
      <p class="empty">{emptyText}</p>
    {/if}
  </div>
</section>

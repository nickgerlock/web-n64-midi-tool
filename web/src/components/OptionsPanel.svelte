<script lang="ts">
  import { getSession } from '../lib/session.svelte.ts';
  import type { OptionVisibility } from '../lib/formats.ts';

  const session = getSession();

  const shown = (key: keyof OptionVisibility) => (session.visible ? session.visible[key] : key === 'debugText');
</script>

<div id="options-panel" class="options-block">
  <h3>Options</h3>
  <div class="options">
    {#if session.engineChoice === 'nick64'}
      <label><input type="checkbox" bind:checked={session.nick64Options.groupByInstrument}> Group by instrument</label>
      <label>
        Loop count
        <input type="number" min="1" max="99" title="Loop count" bind:value={session.nick64Options.loopCount}>
      </label>
      <label>
        Sustain Pedal Output
        <select bind:value={session.nick64Options.sustainPedal}>
          <option value="controller">Use Sustain (MIDI CC64)</option>
          <option value="extendNotes">Extend Notes</option>
        </select>
      </label>
      {#if session.nick64HasSfx}
        <label>
          <input
            type="checkbox"
            disabled={session.busy}
            bind:checked={() => session.options.showSfx, (show) => session.setShowSfx(show)}
          >Include sound effect sequences
        </label>
      {/if}
    {:else}
    {#if shown('separateByInstrument')}
      <label><input type="checkbox" bind:checked={session.options.separateByInstrument}> Separate by instrument</label>
    {/if}
    {#if shown('writeOutLoops')}
      <label>
        <input type="checkbox" bind:checked={session.options.writeOutLoops}> Write out loops
        <input type="number" min="1" max="99" title="Loop count" bind:value={session.options.loopCount}> times
      </label>
    {/if}
    {#if shown('extendTracks')}
      <label>
        <input type="checkbox" bind:checked={session.options.extendTracks}>
        {session.game?.type === 'PaperMario' ? 'Combine sub-segments' : 'Extend short tracks'}
      </label>
    {/if}
    {#if shown('pitchBend')}
      <label>
        Pitch bend range
        <select title="Pitch bend range in semitones" bind:value={session.options.pitchBend}>
          {#each { length: 24 }, i}
            <option value={i + 1}>{i + 1}</option>
          {/each}
        </select>
        semitones
      </label>
    {/if}
    {#if shown('debugText')}
      <label><input type="checkbox" bind:checked={session.options.debugText}>Include debug text file</label>
    {/if}
    {#if session.sfxIndex >= 0}
      <label>
        <input
          type="checkbox"
          disabled={session.busy}
          bind:checked={() => session.options.showSfx, (show) => session.setShowSfx(show)}
        >Show SFX sequences
      </label>
    {/if}
    {/if}
  </div>
</div>

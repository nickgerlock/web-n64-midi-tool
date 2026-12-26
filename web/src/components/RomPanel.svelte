<script lang="ts">
  import { getSession, type Match } from '../lib/session.svelte.ts';
  import GamePicker from './GamePicker.svelte';
  import OptionsPanel from './OptionsPanel.svelte';

  const session = getSession();

  const matchNotes: Record<Match, string> = {
    known: '(matched by ROM checksum)',
    guessed: '(guessed from ROM header)',
    manual: '(chosen manually)',
  };

  let dragging = $state(false);

  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragging = false;
    const file = e.dataTransfer?.files[0];
    if (file) session.openRom(file);
  }

  function onPick(e: Event & { currentTarget: HTMLInputElement }) {
    const file = e.currentTarget.files?.[0];
    if (file) session.openRom(file);
  }

  const details = $derived.by(() => {
    const rom = session.rom;
    if (!rom) return [];
    const h = rom.header;
    return [
      ['File', rom.name],
      ['Size', `${(rom.bytes.length / 1048576).toFixed(1)} MB`],
      ['Header title', h.title || '—'],
      ['Game code', `${h.gameCode || '—'}  (version ${h.version})`],
      ['Byte order', h.order === 'unknown' ? 'unknown (not a standard N64 header)' : `.${h.order}`],
    ];
  });
</script>

<!-- This makes the entire page a valid target for dragging and dropping a ROM. -->
<svelte:document
  ondragover={(e) => { e.preventDefault(); dragging = true; }}
  ondragleave={(e) => { if (!e.relatedTarget) dragging = false; }}
  ondrop={onDrop}
/>

<section class="panel wide" id="rom-panel">
  <h2>ROM</h2>
  <label class={['drop', { over: dragging }]}>
    <input type="file" accept=".z64,.v64,.n64,.rom,.bin" onchange={onPick}>
    <span>
      {#if session.rom}
        <b>{session.rom.name}</b> — drag another ROM, or <u>select file</u>
      {:else}
        Drag ROM here or <u>upload manually</u> (.z64, .v64, .n64)
      {/if}
    </span>
  </label>

  {#if session.rom && session.engineChoice === 'nick64'}
    <dl id="rom-info" class="info">
      <dt>Format</dt>
      <dd class="prose">
        {#each session.nick64Profiles as profile (profile.description)}
          <div>{profile.description} ({profile.songCount})</div>
        {:else}
          —
        {/each}
      </dd>
    </dl>
  {:else if session.rom}
    <dl id="rom-info" class="info">
      <dt>ROM detected</dt>
      <dd>
        {session.game?.name ?? 'Not detected'}
        <span class="note-inline">{session.matched && session.game ? matchNotes[session.matched] : '(choose the game below)'}</span>
        <button class="link" disabled={session.busy} onclick={() => session.openPicker(!session.pickerOpen)}>
          {session.game ? 'Change…' : 'Choose…'}
        </button>
      </dd>
      <dt>Format</dt>
      <dd class="prose">
        {#if session.format}
          {session.format.description}
          {#if session.format.unsupported}Not supported in the web build ({session.format.unsupported}).{/if}
        {:else}
          —
        {/if}
      </dd>
    </dl>
  {/if}

  {#if session.pickerOpen}
    <GamePicker />
  {/if}

  {#if session.rom}
    <dl class="info">
      {#each details as [term, value] (term)}
        <dt>{term}</dt>
        <dd>{value}</dd>
      {/each}
    </dl>
  {/if}

  <OptionsPanel />
</section>

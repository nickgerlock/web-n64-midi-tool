<script lang="ts">
  import { getSession } from '../lib/session.svelte.ts';

  const session = getSession();

  const entries = $derived.by(() => {
    const terms = session.gameFilter.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return session.games
      .map((game, index) => ({ game, index }))
      .filter(({ game, index }) => {
        if (game.name.includes(' (Binary FX)')) return false;
        if (index === session.gameIndex || !terms.length) return true;
        const hay = `${game.name} ${game.type}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
  });
</script>

<div class="picker">
  <input
    type="search"
    placeholder="Filter games…"
    autocomplete="off"
    bind:value={session.gameFilter}
    {@attach (el) => el.focus()}
  >
  <select size="9" onchange={(e) => session.chooseGame(Number(e.currentTarget.value))}>
    {#each entries as { game, index } (index)}
      <option
        value={index}
        title={game.type}
        selected={index === session.gameIndex}
        {@attach (el) => { if (index === session.gameIndex) el.scrollIntoView({ block: 'nearest' }); }}
      >{game.name}</option>
    {/each}
  </select>
  <div class="picker-actions">
    <button class="secondary" onclick={() => session.openPicker(false)}>Cancel</button>
  </div>
</div>

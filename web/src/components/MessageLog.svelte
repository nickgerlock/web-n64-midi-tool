<script lang="ts">
  import { getSession } from '../lib/session.svelte.ts';

  const session = getSession();

  let list = $state<HTMLOListElement>();

  $effect(() => {
    void session.messages.length;
    if (list) list.scrollTop = list.scrollHeight;
  });
</script>

<section class="panel wide" id="log-panel">
  <div class="tracks-head">
    <h2>Messages</h2>
    <button class="link" onclick={() => session.clearLog()}>Clear</button>
  </div>
  <ol id="log" bind:this={list}>
    {#each session.messages as line (line.id)}
      <li class={line.kind}>{line.text}</li>
    {/each}
  </ol>
</section>

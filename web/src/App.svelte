<script lang="ts">
  import { Session, setSession } from './lib/session.svelte.ts';
  import RomPanel from './components/RomPanel.svelte';
  import TrackTable from './components/TrackTable.svelte';
  import MessageLog from './components/MessageLog.svelte';

  const session = setSession(new Session());
  session.start();

  $effect(() => {
    document.body.classList.toggle('busy', session.busy);
  });
</script>

<header>
  <h1>N64 MIDI Tool
    <!-- <span class="sub">web version</span> -->
  </h1>
  <p class="lede">This tool lets you take an N64 ROM and extract its music sequence data.
    This data can be exported as MIDI, or as the raw binary format used by the game. Most (but not all) ROMs are supported.
  </p>

  <p class="lede">
    Drag a ROM file below to get started.
  </p>

  <fieldset class="engine-choice" disabled={session.busy}>
    <legend>Extraction Engine</legend>
    <label>
      <input type="radio" name="engine" value="nick64" checked={session.engineChoice === 'nick64'} onchange={() => session.setEngine('nick64')}>
      Nick64 (Modern)
    </label>
    <label>
      <input type="radio" name="engine" value="legacy" checked={session.engineChoice === 'legacy'} onchange={() => session.setEngine('legacy')}>
      N64MidiTool (Legacy)
    </label>
  </fieldset>
</header>

<main>
  <RomPanel />
  <TrackTable />
  <MessageLog />
</main>

<footer>
  <p>
    Almost all code derived from <a href="https://github.com/jombo23/N64-Tools/tree/master/N64MidiTool">N64MidiTool</a>
    from the N64-Tools library. We stand on the shoulders of giants.
  </p>

  <p>
    AI disclosure: AI was used heavily in the development of this site, but I have ensured everything a user interacts with (design, copy, etc) was written by a human (me). Humans are #1.
  </p>

  <p>
  <a href="https://github.com/nickgerlock/web-n64-midi-tool">Github</a>
  </p>

</footer>

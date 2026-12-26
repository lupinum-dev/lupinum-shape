<script setup lang="ts">
// The start page follows one real project, examples/logos/pegel, from the brief to the files.
// Title, description, links and the install command come from content/home.md.
const home = await useGinko("home");
const data = computed(() => home.value.data);
useGinkoSeo(() => ({ title: data.value.title, description: data.value.description }));
const { href } = await useDocsSite();
const to = (raw: string) => (raw.startsWith("$") ? href(raw) : raw);

const pegel = "/examples/logos/pegel";
const others = [
  {
    name: "Fermata",
    what: "A small hall for chamber music",
    folder: "fermata",
    picture: "mockups/poster.svg",
  },
  {
    name: "Tandem",
    what: "Cargo bikes that a whole city shares",
    folder: "tandem",
    picture: "mockups/app.svg",
  },
];
const ways = [
  {
    title: "With your agent",
    text: "An MCP server for Claude Code, Codex, Cursor and others. It writes everything into one folder.",
    link: "Make your first logo",
    href: "$docs.get-started",
  },
  {
    title: "By hand",
    text: "Shape Studio in the browser, with dimensions, relations and construction lines. No account.",
    link: "Draw in Shape Studio",
    href: "$docs.draw-in-studio",
  },
  {
    title: "In your code",
    text: "The TypeScript library behind both: typed commands, undo, clean SVG. No browser needed.",
    link: "Use the library",
    href: "$docs.use-the-library",
  },
];
</script>

<template>
  <div class="home">
    <section class="hero">
      <div class="hero-text">
        <h1>{{ data.title }}</h1>
        <p>{{ data.description }}</p>
        <div class="actions">
          <NuxtLink :to="to(data.links[0]!.href)" class="docs-button is-large is-primary">{{
            data.links[0]!.label
          }}</NuxtLink>
          <a :href="data.links[1]!.href" class="docs-button is-large">{{ data.links[1]!.label }}</a>
        </div>
        <code class="install">{{ data.install }}</code>
      </div>
      <img
        class="hero-picture"
        src="/examples/logos/fermata/slides/03-construction.svg"
        width="1920"
        height="1080"
        alt="The Fermata mark with the five circles it is built from"
      />
    </section>

    <section class="project" aria-labelledby="project-title">
      <h2 id="project-title">One project, from the brief to the business card</h2>

      <div class="step">
        <div class="step-text">
          <h3>You write a brief</h3>
          <p>Say who the logo is for, where people see it, and what it must not look like.</p>
        </div>
        <blockquote>
          Pegel builds river gauges and flood warning software for councils. It must look calm and
          exact. No wave and no water drop. Sketch first and show me the sheet.
        </blockquote>
      </div>

      <div class="step">
        <div class="step-text">
          <h3>You get a sheet of ideas</h3>
          <p>
            Rough and black, so the form has to work alone. You choose by number. Here it was number
            1.
          </p>
        </div>
        <img
          :src="`${pegel}/sketches.png`"
          width="1920"
          height="960"
          loading="lazy"
          alt="Eighteen numbered sketches"
        />
      </div>

      <div class="step">
        <div class="step-text">
          <h3>The agent builds it exactly</h3>
          <p>
            A post, a head and two equal gaps. The agent describes shapes; the tools compute the
            outline and measure it. Change one number, and every gap follows.
          </p>
        </div>
        <img
          :src="`${pegel}/slides/03-construction.svg`"
          width="1920"
          height="1080"
          loading="lazy"
          alt="Construction of the Pegel mark with its circle and guide lines"
        />
      </div>

      <div class="step">
        <div class="step-text">
          <h3>Your client sees the reasons</h3>
          <p>
            Slides for construction, spacing, colour and small sizes, as PDF, SVG and PNG. Every
            number on them is measured in the mark.
          </p>
          <p><a :href="`${pegel}/pegel-presentation.pdf`">Open the presentation (PDF)</a></p>
        </div>
        <img
          :src="`${pegel}/slides/06-lockup.svg`"
          width="1920"
          height="1080"
          loading="lazy"
          alt="Slide that shows the measures between mark and name"
        />
      </div>

      <div class="step">
        <div class="step-text">
          <h3>And the logo in use</h3>
          <p>
            Cards, signs, vans, apps and reports in thirteen scenes, then a folder with every file:
            mark, wordmark, lockups, app icon and favicon.
          </p>
        </div>
        <img
          :src="`${pegel}/mockups/cards.svg`"
          width="1440"
          height="900"
          loading="lazy"
          alt="The Pegel logo on two business cards"
        />
      </div>
    </section>

    <section class="more" aria-labelledby="more-title">
      <h2 id="more-title">Two more, made the same way</h2>
      <div class="pair">
        <NuxtLink v-for="logo in others" :key="logo.name" :to="href('$docs.examples')">
          <img
            :src="`/examples/logos/${logo.folder}/${logo.picture}`"
            width="1440"
            height="900"
            loading="lazy"
            :alt="`The ${logo.name} logo in use`"
          />
          <strong>{{ logo.name }}</strong>
          <span>{{ logo.what }}</span>
        </NuxtLink>
      </div>
      <p class="note">The companies are invented. All files are in the repository.</p>
    </section>

    <section class="studio" aria-labelledby="studio-title">
      <div>
        <h2 id="studio-title">Take over by hand at any time</h2>
        <p>
          Every logo is also a project for Shape Studio. Open it to see each circle, change the
          slides, or draw a mark of your own.
        </p>
        <a href="/studio/" class="docs-button is-large">Open the Studio</a>
      </div>
      <img
        src="/images/studio-build.png"
        width="2160"
        height="1350"
        loading="lazy"
        alt="Shape Studio with three circles that form a rounded triangle"
      />
    </section>

    <section class="ways" aria-label="Three ways to use it">
      <div v-for="way in ways" :key="way.title">
        <h2>{{ way.title }}</h2>
        <p>{{ way.text }}</p>
        <NuxtLink :to="href(way.href)">{{ way.link }}</NuxtLink>
      </div>
    </section>
  </div>
</template>

<style scoped>
.home {
  max-width: 76rem;
  margin: 0 auto;
  padding: 0 1.5rem 6rem;
  color: var(--foreground);
}
h1,
h2,
h3,
p {
  margin: 0;
  text-wrap: pretty;
}
h1 {
  font-size: clamp(2.5rem, 1.4rem + 4.4vw, 4.25rem);
  font-weight: 650;
  line-height: 1;
  letter-spacing: -0.04em;
  text-wrap: balance;
}
h2 {
  font-size: clamp(1.6rem, 1.2rem + 1.6vw, 2.25rem);
  font-weight: 650;
  line-height: 1.1;
  letter-spacing: -0.03em;
  text-wrap: balance;
}
h3 {
  font-size: 1.25rem;
  font-weight: 600;
  letter-spacing: -0.015em;
}
p {
  color: var(--muted-foreground);
  line-height: 1.6;
}
img {
  display: block;
  width: 100%;
  height: auto;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: #fff;
}
a:not(.docs-button) {
  color: var(--primary);
  text-underline-offset: 0.2em;
}

.hero {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 6fr);
  gap: 3.5rem;
  align-items: center;
  padding: 5rem 0 6rem;
}
.hero-text p {
  margin-top: 1.5rem;
  font-size: 1.1875rem;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.625rem;
  margin-top: 2rem;
}
.install {
  display: block;
  margin-top: 1.25rem;
  color: var(--muted-foreground);
  font: 500 0.875rem/1.5 var(--font-mono);
  overflow-wrap: anywhere;
}

.step {
  display: grid;
  grid-template-columns: minmax(0, 4fr) minmax(0, 8fr);
  gap: 3.5rem;
  padding: 3rem 0;
}
.step + .step {
  border-top: 1px solid var(--border);
}
.project > h2 {
  padding-top: 3rem;
  border-top: 1px solid var(--foreground);
}
.step-text {
  display: grid;
  gap: 0.75rem;
  align-content: start;
}
blockquote {
  margin: 0;
  font-size: clamp(1.25rem, 1rem + 1.2vw, 1.75rem);
  line-height: 1.4;
  letter-spacing: -0.015em;
  text-wrap: pretty;
}

.more {
  padding: 3rem 0;
  border-top: 1px solid var(--foreground);
}
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2rem;
  margin-top: 2rem;
}
.pair a {
  display: grid;
  gap: 0.25rem;
  color: var(--foreground);
  text-decoration: none;
}
.pair img {
  margin-bottom: 0.75rem;
}
.pair span,
.note {
  color: var(--muted-foreground);
}
.pair a:hover strong {
  color: var(--primary);
}
.note {
  margin-top: 1.5rem;
  font-size: 0.875rem;
}

.studio {
  display: grid;
  grid-template-columns: minmax(0, 4fr) minmax(0, 8fr);
  gap: 3.5rem;
  align-items: center;
  padding: 4rem 0;
  border-top: 1px solid var(--foreground);
}
.studio p {
  margin: 1rem 0 1.5rem;
}

.ways {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3rem;
  padding-top: 3rem;
  border-top: 1px solid var(--foreground);
}
.ways h2 {
  font-size: 1.25rem;
  letter-spacing: -0.015em;
}
.ways p {
  margin: 0.625rem 0 1rem;
}

@media (max-width: 56rem) {
  .hero,
  .step,
  .studio,
  .ways {
    grid-template-columns: minmax(0, 1fr);
    gap: 1.5rem;
  }
  .hero {
    padding: 3rem 0 4rem;
    gap: 2.5rem;
  }
  .step {
    padding: 2.25rem 0;
  }
}
@media (max-width: 40rem) {
  .home {
    padding-inline: 1rem;
  }
  .pair {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

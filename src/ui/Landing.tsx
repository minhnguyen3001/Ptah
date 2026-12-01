import { useState } from 'react';
import { FEATURED } from '../geo/geocode';
import type { Place } from '../geo/types';
import { deleteProject, listProjects, type Project } from '../project/store';
import { SearchBox } from './SearchBox';
import { Logo } from './Logo';

export function Landing({ onOpenPlace, onOpenProject, notice }: { onOpenPlace: (p: Place) => void; onOpenProject: (p: Project) => void; notice?: string | null }) {
  const [projects, setProjects] = useState(listProjects);

  return (
    <div className="landing">
      <div className="landing-bg" aria-hidden />
      <header className="landing-top">
        <div className="brand"><Logo size={28} />Ptah</div>
        <span className="pill">Early preview</span>
      </header>
      <main className="hero">
        <h1>
          Any real city.<br />
          <em>Yours to reshape.</em>
        </h1>
        <p className="lede">
          Search anywhere on Earth. Walk its real streets in 3D, redraw its roads and skyline, and watch a living city of people,
          cars, motorbikes, buses and trains respond.
        </p>
        {notice && <p className="notice" role="alert">{notice}</p>}
        <SearchBox onPick={onOpenPlace} autoFocus />
        <section className="featured">
          <h2>Start somewhere iconic</h2>
          <div className="cards">
            {FEATURED.map((f) => (
              <button key={f.name} className="card" onClick={() => onOpenPlace(f)}>
                <span className="card-title">{f.name}</span>
                <span className="card-sub">{f.displayName}</span>
                <span className="card-tag">{f.tagline}</span>
              </button>
            ))}
          </div>
        </section>
        {projects.length > 0 && (
          <section className="recent">
            <h2>Your projects</h2>
            <ul>
              {projects.slice(0, 8).map((p) => (
                <li key={p.id}>
                  <button className="recent-open" onClick={() => onOpenProject(p)}>
                    <strong>{p.name}</strong>
                    <span>{p.edits.length} change{p.edits.length === 1 ? '' : 's'} · {new Date(p.updatedAt).toLocaleDateString()}</span>
                  </button>
                  <button
                    className="icon-btn"
                    aria-label={`Delete ${p.name}`}
                    onClick={() => {
                      if (!confirm(`Delete project “${p.name}”? This cannot be undone.`)) return;
                      deleteProject(p.id);
                      setProjects(listProjects());
                    }}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
      <footer className="landing-foot">
        <div className="foot-grid">
          <div className="foot-brand">
            <div className="brand"><Logo size={26} />Ptah</div>
            <p>A real-world city simulator: explore, redesign and test a city's streets, buildings and transit in your browser.</p>
            <p className="credit">
              Developed by <strong>Minh Nguyen</strong> with the assistance of{' '}
              <a href="https://www.anthropic.com/claude-code" target="_blank" rel="noreferrer">Claude Code</a>.
            </p>
          </div>
          <nav className="foot-col" aria-label="Project">
            <h3>Project</h3>
            <a href="https://github.com/minhnguyen3001/Ptah" target="_blank" rel="noreferrer">Source code on GitHub</a>
            <a href="https://github.com/minhnguyen3001/Ptah#how-to-play-2-minute-guide" target="_blank" rel="noreferrer">How to play</a>
            <a href="https://github.com/minhnguyen3001/Ptah/issues" target="_blank" rel="noreferrer">Report a problem</a>
          </nav>
          <div className="foot-col">
            <h3>Data</h3>
            <span>Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a></span>
            <span>City ring: <a href="https://openfreemap.org/" target="_blank" rel="noreferrer">OpenFreeMap</a> © OpenMapTiles</span>
            <span>Terrain: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noreferrer">AWS Terrain Tiles</a></span>
          </div>
        </div>
        <div className="foot-base">
          <span>© {new Date().getFullYear()} Minh Nguyen · BSD 3-Clause license</span>
          <span>People and vehicles are synthetic simulations, not real individuals. Results are illustrative, not forecasts.</span>
        </div>
      </footer>
    </div>
  );
}

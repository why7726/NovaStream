import React, { useEffect, useState } from 'react';
import { Loader2, AlertTriangle, Gauge } from 'lucide-react';
import authService from '../../services/authService';
import { tr } from '../../i18n';

/* Espace admin → Lectures : comment les films sont lus (30 derniers jours) et,
   surtout, POURQUOI ils sont transcodés. Un transcodage coûte du temps au
   démarrage, à chaque saut, et occupe la carte graphique : savoir ce qui le
   provoque dit quoi améliorer. Plus le temps de démarrage du transcodeur de
   Plex, qui trahit un cache GPU vidé (mise à jour du pilote NVIDIA). */
const RAISONS = {
  video: () => tr('Vidéo illisible par l\'appareil'),
  qualite: () => tr('Qualité réduite choisie'),
  'sous-titres': () => tr('Sous-titres image à incruster'),
  son: () => tr('Son illisible par le navigateur'),
  'piste-son': () => tr('Langue hors 1re piste'),
  safari: () => tr('Safari (pas de remballage)'),
  'sans-mse': () => tr('Navigateur trop ancien'),
};
const METHODES = [
  ['direct', () => tr('Lecture directe'), 'bg-emerald-400'],
  ['remux', () => tr('Remballage Nova'), 'bg-sky-400'],
  ['transcode', () => tr('Transcodage Plex'), 'bg-amber-400'],
];

export default function LecturesAdmin() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    fetch('/api/admin/lectures', { headers: { Authorization: `Bearer ${authService.getToken()}` } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(tr('Impossible')))))
      .then(setD).catch((e) => setErr(e.message));
  }, []);

  if (err) return <p className="text-red-400 text-sm">{err}</p>;
  if (!d) return <div className="flex justify-center py-16"><Loader2 className="animate-spin text-white/40" /></div>;

  const total = METHODES.reduce((s, [k]) => s + (d.methodes[k] || 0), 0);
  const raisons = Object.entries(d.raisons).sort((a, b) => b[1] - a[1]);
  const maxR = Math.max(1, ...raisons.map((r) => r[1]));
  const sec = (ms) => (ms / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 });

  return (
    <div className="space-y-6">
      {/* Démarrage du transcodeur */}
      <section className={`rounded-2xl p-5 border ${d.demarrage.lent ? 'bg-amber-500/10 border-amber-400/30' : 'bg-white/[0.03] border-white/10'}`}>
        <div className="flex items-center gap-2 font-bold mb-1">
          {d.demarrage.lent ? <AlertTriangle size={17} className="text-amber-300" /> : <Gauge size={17} className="text-white/60" />}
          {tr('Démarrage du transcodeur Plex')}
        </div>
        {d.demarrage.mediane == null ? (
          <p className="text-sm text-white/50">{tr('Pas encore de mesure depuis le dernier redémarrage de Nova.')}</p>
        ) : (
          <p className="text-sm text-white/70">
            {tr('{0} s en moyenne avant la première image ({1} mesures récentes).', [sec(d.demarrage.mediane), d.demarrage.mesures])}
            {' '}
            {d.demarrage.lent
              ? tr('C\'est anormalement lent (1 à 2 s attendues). Cause la plus probable : une mise à jour du pilote de la carte graphique a vidé le cache de Plex.')
              : tr('Normal.')}
          </p>
        )}
      </section>

      {/* Répartition */}
      <section className="rounded-2xl p-5 bg-white/[0.03] border border-white/10">
        <div className="font-bold mb-3">{tr('Lectures des 30 derniers jours')} <span className="text-white/40 font-normal">· {total}</span></div>
        {total > 0 && (
          <div className="flex h-3 rounded-full overflow-hidden mb-3">
            {METHODES.map(([k, , c]) => (d.methodes[k] ? <div key={k} className={c} style={{ width: `${(d.methodes[k] / total) * 100}%` }} /> : null))}
          </div>
        )}
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-white/70">
          {METHODES.map(([k, nom, c]) => (
            <span key={k} className="flex items-center gap-2"><span className={`w-2.5 h-2.5 rounded-full ${c}`} />{nom()} : <b className="text-white">{d.methodes[k] || 0}</b></span>
          ))}
        </div>
      </section>

      {/* Raisons */}
      <section className="rounded-2xl p-5 bg-white/[0.03] border border-white/10">
        <div className="font-bold mb-3">{tr('Pourquoi ça transcode')}</div>
        {raisons.length === 0 ? (
          <p className="text-sm text-white/50">{tr('Rien d\'enregistré pour l\'instant : les raisons sont notées à partir de maintenant.')}</p>
        ) : (
          <ul className="space-y-2">
            {raisons.map(([k, n]) => (
              <li key={k} className="text-sm">
                <div className="flex justify-between text-white/75 mb-1"><span>{RAISONS[k] ? RAISONS[k]() : k}</span><b className="text-white">{n}</b></div>
                <div className="h-1.5 rounded-full bg-white/10"><div className="h-full rounded-full bg-amber-400/80" style={{ width: `${(n / maxR) * 100}%` }} /></div>
              </li>
            ))}
          </ul>
        )}
        {d.sansRaison > 0 && <p className="text-xs text-white/35 mt-3">{tr('{0} transcodages plus anciens, sans raison notée.', [d.sansRaison])}</p>}
      </section>

      {/* Appareils */}
      {d.appareils.some((a) => a.appareil !== 'inconnu') && (
        <section className="rounded-2xl p-5 bg-white/[0.03] border border-white/10">
          <div className="font-bold mb-3">{tr('Par appareil')}</div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-white/40 text-left"><th className="font-normal pb-2">{tr('Appareil')}</th>{METHODES.map(([k, nom]) => <th key={k} className="font-normal pb-2 text-right pl-3">{nom()}</th>)}</tr></thead>
              <tbody>
                {d.appareils.filter((a) => a.appareil !== 'inconnu').map((a) => (
                  <tr key={a.appareil} className="border-t border-white/5 text-white/75">
                    <td className="py-1.5">{a.appareil}</td>
                    {METHODES.map(([k]) => <td key={k} className="py-1.5 text-right pl-3">{a[k] || 0}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

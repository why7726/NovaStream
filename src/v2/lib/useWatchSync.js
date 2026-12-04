// Wires the existing PlayerV2 <video> into a watch-party session WITHOUT
// touching the player's own controls. It observes the video's native
// play/pause/seeked events (host → broadcast) and applies remote state
// (guest → follow), using a suppress flag to avoid feedback loops.
//
// Audio / subtitles / quality stay 100% independent per person — only the
// playback position + play/pause are synchronized.
import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { getCurrent, on, sendControl, sendSync, sendBuffering, connectSession, isConnected, leave } from './watchParty';
import authService from '../../services/authService';

export default function useWatchSync(videoRef) {
  const navigate = useNavigate();
  const { id } = useParams();

  useEffect(() => {
    const cur = getCurrent();
    if (!cur) return; // normal (solo) playback — do nothing.

    const isHost = !!cur.isHost;
    /* L'hôte annonce l'épisode qu'il regarde : s'il est passé au suivant (ou en
       a choisi un autre), la séance bascule et tout le monde le suit. Les
       participants, eux, se (re)connectent simplement. */
    if (isHost) connectSession({ ...cur, enCours: id ? String(id) : undefined });
    else if (!isConnected()) connectSession(cur);
    let suppress = false;
    const offs = [];

    const video = () => videoRef.current;

    // Buffering awareness (everyone) → powers "en attente que X charge".
    // Debounced: transcoded streams fire brief `waiting` events constantly, so we
    // only report buffering if it lasts >1.4s, and clear it the instant it resumes.
    let bufTimer = null;
    let lastBuf = false;
    const setBuf = (b) => { if (b === lastBuf) return; lastBuf = b; sendBuffering(b); };
    const clearBuf = () => { if (bufTimer) { clearTimeout(bufTimer); bufTimer = null; } };
    const onWaiting = () => { clearBuf(); bufTimer = setTimeout(() => { bufTimer = null; setBuf(true); }, 1400); };
    const onResume = () => { clearBuf(); setBuf(false); };
    const attachBuffer = () => {
      const v = video(); if (!v) return false;
      v.addEventListener('waiting', onWaiting);
      v.addEventListener('playing', onResume);
      v.addEventListener('canplay', onResume);
      v.addEventListener('timeupdate', onResume);
      offs.push(() => { v.removeEventListener('waiting', onWaiting); v.removeEventListener('playing', onResume); v.removeEventListener('canplay', onResume); v.removeEventListener('timeupdate', onResume); clearBuf(); });
      return true;
    };
    if (!attachBuffer()) {
      const bt = setInterval(() => { if (attachBuffer()) clearInterval(bt); }, 200);
      offs.push(() => clearInterval(bt));
    }
    /* Nouvel épisode : on se déclare « en chargement » tout de suite. L'hôte
       (option « Attendre tous ») reste en pause tant que quelqu'un charge —
       avant, il repartait seul et les autres, en retard, couraient derrière à
       coups de sauts qui relançaient le chargement : la séance se désynchronisait. */
    lastBuf = false; setBuf(true);
    offs.push(() => setBuf(false));

    // Participants : l'hôte change d'épisode → on le suit.
    if (!isHost) {
      offs.push(on('launch', ({ mediaId } = {}) => {
        if (mediaId && String(mediaId) !== String(id)) navigate(`/play/${mediaId}`, { replace: true });
      }));
    }

    // Session ended by the host → clean up and go home.
    offs.push(on('ended', () => {
      const guest = authService.getUser()?.guest;
      leave();
      if (guest) {
        // Guests have no real account — log out and hard-reload to a clean state
        // (avoids the app briefly hitting authed endpoints as a dead guest).
        authService.logout();
        window.location.replace('/login');
      } else {
        navigate('/', { replace: true });
      }
    }));

    if (isHost) {
      const emit = () => {
        const v = video(); if (!v || suppress) return;
        sendControl({ playing: !v.paused, position: v.currentTime });
      };
      const attach = () => {
        const v = video(); if (!v) return false;
        v.addEventListener('play', emit);
        v.addEventListener('pause', emit);
        v.addEventListener('seeked', emit);
        offs.push(() => { v.removeEventListener('play', emit); v.removeEventListener('pause', emit); v.removeEventListener('seeked', emit); });
        return true;
      };
      // The ref may not be populated on the very first tick.
      if (!attach()) {
        const t = setInterval(() => { if (attach()) clearInterval(t); }, 200);
        offs.push(() => clearInterval(t));
      }
      // Drift-correction heartbeat.
      const hb = setInterval(() => {
        const v = video(); if (v) sendSync({ playing: !v.paused, position: v.currentTime });
      }, 2000);
      offs.push(() => clearInterval(hb));
    } else {
      /* Écart toléré : une action de l'hôte (pause, saut) s'applique dès 1 s ;
         le battement régulier ne recale qu'au-delà de 2,5 s, pour ne pas
         « courir après » l'hôte pendant un chargement. */
      let enAttente = null;
      /* Dernier saut fait pour suivre l'hôte. Tant que la vidéo charge encore
         à cet endroit, le battement régulier ne doit PAS relancer un saut : avec
         un transcodage, chaque saut redémarre le chargement à zéro. Le 3/12, un
         chargement de ~17 s dépassait le seuil, le battement re-sautait, ce qui
         relançait encore le chargement : l'invité ne rattrapait jamais l'hôte. */
      let dernierSaut = null;   // { at, position }
      const apply = (st, seuil = 1, battement = false) => {
        const v = video(); if (!v || !st) return;
        // Vidéo pas encore prête (épisode qui charge) : on appliquera dès qu'elle l'est.
        if (v.readyState < 1) {
          const premier = !enAttente;
          enAttente = st;
          if (premier) {
            const quandPrete = () => { const e = enAttente; enAttente = null; apply(e, 1); };
            v.addEventListener('loadedmetadata', quandPrete, { once: true });
            offs.push(() => v.removeEventListener('loadedmetadata', quandPrete));
          }
          return;
        }
        suppress = true;
        const ecart = st.position - v.currentTime;   // > 0 : on est en retard
        const chargeEncore = dernierSaut && Date.now() - dernierSaut.at < 45000 && (v.seeking || v.readyState < 3);
        if (battement && chargeEncore) {
          /* Encore en train de charger le dernier saut : on attend qu'il aboutisse.
             Le battement suivant recalera s'il le faut. On ne re-saute que si
             l'hôte est parti ailleurs (> 30 s du saut en cours). */
          const attendu = dernierSaut.position + (st.playing ? (Date.now() - dernierSaut.at) / 1000 : 0);
          if (Math.abs(st.position - attendu) > 30) {
            dernierSaut = { at: Date.now(), position: st.position };
            try { v.currentTime = st.position; } catch {}
          }
        } else if (Math.abs(ecart) > seuil) {
          dernierSaut = { at: Date.now(), position: st.position };
          try { v.currentTime = st.position; } catch {}
          v.playbackRate = 1;
        } else if (st.playing && !v.paused && Math.abs(ecart) > 0.35) {
          /* Petit écart (moins que le seuil) : on ne saute pas — un saut relance
             le chargement. On accélère ou ralentit à peine (±8 %, le son garde
             sa hauteur) jusqu'à rejoindre l'hôte, en quelques secondes. */
          v.playbackRate = ecart > 0 ? 1.08 : 0.92;
        } else {
          v.playbackRate = 1;
        }
        if (st.playing && v.paused) v.play().catch(() => {});
        if (!st.playing && !v.paused) v.pause();
        setTimeout(() => { suppress = false; }, 350);
      };
      offs.push(on('control', (st) => apply(st, 1)));
      offs.push(on('sync', (st) => apply(st, 2.5, true)));
    }

    return () => { offs.forEach((fn) => fn && fn()); const v = video(); if (v) v.playbackRate = 1; };
  }, [videoRef, navigate, id]);
}

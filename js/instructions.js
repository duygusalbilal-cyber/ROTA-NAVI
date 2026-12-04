// OSRM manevralarını Türkçe yönlendirme metnine ve simgeye dönüştürür

const MOD = {
  'uturn': 'U dönüşü yapın',
  'sharp right': 'keskin sağa dönün',
  'right': 'sağa dönün',
  'slight right': 'hafif sağa dönün',
  'straight': 'düz devam edin',
  'slight left': 'hafif sola dönün',
  'left': 'sola dönün',
  'sharp left': 'keskin sola dönün',
};

const KEEP = {
  'slight right': 'sağdan devam edin', 'right': 'sağdan devam edin', 'sharp right': 'sağdan devam edin',
  'slight left': 'soldan devam edin', 'left': 'soldan devam edin', 'sharp left': 'soldan devam edin',
  'straight': 'düz devam edin',
};

const ORD = ['', 'birinci', 'ikinci', 'üçüncü', 'dördüncü', 'beşinci', 'altıncı', 'yedinci', 'sekizinci'];

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function road(step) {
  const n = step.name && step.name.trim();
  const r = step.ref && step.ref.trim();
  if (n && r) return `${n} (${r})`;
  return n || r || '';
}

// Kısa metin (ekranda büyük tabela)
export function instructionText(step) {
  const m = step.maneuver || {};
  const mod = m.modifier || 'straight';
  const rd = road(step);
  const onto = rd ? ` — ${rd}` : '';
  switch (m.type) {
    case 'depart': return step.viaDepart ? `Yola devam edin${rd ? ': ' + rd : ''}` : `Yola çıkın${rd ? ': ' + rd : ''}`;
    case 'arrive': return step.via ? `Ara durak: ${step.viaName}` : 'Varış noktası';
    case 'roundabout':
    case 'rotary': {
      const ex = m.exit ? `${ORD[m.exit] || m.exit + '.'} çıkıştan` : 'uygun çıkıştan';
      return `Göbekten ${ex} çıkın${onto}`;
    }
    case 'roundabout turn': return `Göbekte ${MOD[mod] || 'devam edin'}${onto}`;
    case 'exit roundabout':
    case 'exit rotary': return `Göbekten çıkın${onto}`;
    case 'merge': return `Trafiğe katılın${onto}`;
    case 'on ramp': return `Bağlantı yoluna girin${onto}`;
    case 'off ramp': return `${mod.includes('left') ? 'Soldaki' : 'Sağdaki'} çıkışı kullanın${onto}`;
    case 'fork': return `Ayrımda ${KEEP[mod] || 'devam edin'}${onto}`;
    case 'end of road': return `Yolun sonunda ${MOD[mod] || 'dönün'}${onto}`;
    case 'new name':
    case 'continue':
      if (mod === 'straight') return `Düz devam edin${onto}`;
      return `${cap(MOD[mod] || 'devam edin')}${onto}`;
    case 'turn':
    default:
      return `${cap(MOD[mod] || 'devam edin')}${onto}`;
  }
}

// Sesli komut: mesafe öneki ile
export function spokenText(step, distM) {
  const m = step.maneuver || {};
  if (m.type === 'arrive' && step.via) {
    return distM > 60 ? `${distPhrase(distM)} ara durağınıza ulaşacaksınız.` : 'Ara durağınıza ulaştınız.';
  }
  if (m.type === 'arrive') {
    return distM > 60 ? `${distPhrase(distM)} varış noktanıza ulaşacaksınız.` : 'Varış noktanıza ulaştınız.';
  }
  let core = instructionText(step).replace(' — ', ', ');
  core = core.charAt(0).toLowerCase() + core.slice(1);
  if (distM == null || distM < 50) return cap(core) + '.';
  return `${distPhrase(distM)} ${core}.`;
}

function distPhrase(m) {
  if (m >= 950) {
    const km = Math.round(m / 100) / 10;
    return `${String(km).replace('.', ' virgül ')} kilometre sonra`;
  }
  const r = m >= 300 ? Math.round(m / 100) * 100 : Math.round(m / 50) * 50;
  return `${r} metre sonra`;
}

// Yön simgesi (SVG ok)
export function maneuverIcon(step) {
  const m = step.maneuver || {};
  const t = m.type;
  const mod = m.modifier || 'straight';
  if (t === 'arrive') return svg('<path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"/>', true);
  if (t === 'roundabout' || t === 'rotary' || t === 'roundabout turn')
    return svg('<circle cx="12" cy="13" r="4.5" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M12 8.5V2M9 5l3-3 3 3" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 17.5V22" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>');
  const rot = {
    'straight': 0, 'slight right': 35, 'right': 90, 'sharp right': 135,
    'slight left': -35, 'left': -90, 'sharp left': -135, 'uturn': 180,
  }[mod] ?? 0;
  if (mod === 'uturn')
    return svg('<path d="M8 21V9a4 4 0 0 1 8 0v6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/><path d="M12.5 12l3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>');
  return svg(`<g transform="rotate(${rot} 12 12)"><path d="M12 22V5" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/><path d="M6 10.5L12 4l6 6.5" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></g>`);
}

function svg(inner, fill = false) {
  return `<svg viewBox="0 0 24 24" ${fill ? 'fill="currentColor"' : ''} aria-hidden="true">${inner}</svg>`;
}

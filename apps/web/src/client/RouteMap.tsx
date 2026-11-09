import { initials, type Partner } from './partners';

const HEIGHT = 260;
const ORIGIN_X = 26;
const NODE_X = 300;

/** Liquidity routes from the one Stellar balance to each partner. The active route lights up. */
export function RouteMap({ partners, activeAddress }: { partners: Partner[]; activeAddress?: string }) {
  const shown = partners.slice(0, 4);
  const gap = HEIGHT / (shown.length + 1);
  const originY = HEIGHT / 2;
  return (
    <svg className={`route ${activeAddress ? 'live' : ''}`} viewBox={`0 0 340 ${HEIGHT}`} aria-hidden="true">
      {shown.map((p, i) => {
        const y = gap * (i + 1);
        const d = `M${ORIGIN_X} ${originY} C ${ORIGIN_X + 130} ${originY}, ${NODE_X - 130} ${y}, ${NODE_X - 18} ${y}`;
        return (
          <g key={p.id} className={p.address === activeAddress ? 'on' : ''}>
            <path className="route-line" d={d} />
            <path className="route-packet" d={d} pathLength={100} style={{ animationDelay: `${i * -1.2}s` }} />
            <rect className="route-node" x={NODE_X - 18} y={y - 14} width={36} height={28} rx={6} />
            <text x={NODE_X} y={y + 4}>
              {initials(p.name)}
            </text>
          </g>
        );
      })}
      <circle className="route-origin" cx={ORIGIN_X} cy={originY} r={6} />
    </svg>
  );
}

/** Stellar-to-partner transfer, filled as the intent advances. */
export function TransferBeam(props: { partner: Partner; progress: number; running: boolean; failed: boolean }) {
  const { partner, progress, running, failed } = props;
  return (
    <div className={`beam ${running ? 'running' : ''} ${failed ? 'bad' : ''}`}>
      <span className="beam-node lit">VAULT</span>
      <span className="beam-track">
        <i style={{ width: `${progress}%` }} />
      </span>
      <span className={`beam-node ${progress === 100 ? 'lit' : ''}`}>{initials(partner.name)}</span>
    </div>
  );
}

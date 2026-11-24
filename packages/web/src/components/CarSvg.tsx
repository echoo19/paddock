import { useMemo } from 'react';
import type { Design } from '@paddock/shared';
import { buildCarArt } from '../race/car-art';

interface Props {
  design: Design;
  /** Degrees; 0 faces right. */
  rotate?: number;
  className?: string;
  /** Fixed meters of length the viewBox spans, so cars of different size compare at the same scale. */
  span?: number;
  title?: string;
}

/** The same top-down drawing the race uses, as SVG. */
export function CarSvg({ design, rotate = 0, className, span, title }: Props) {
  const art = useMemo(() => buildCarArt(design), [design]);
  const pad = 0.25;
  const halfLen = span ? span / 2 : Math.max(Math.abs(art.minX), Math.abs(art.maxX)) + pad;
  const halfW = span ? span / 4.2 : art.halfWidth + pad;
  const vertical = Math.abs(rotate % 180) === 90;
  const vb = vertical
    ? `${-halfW} ${-halfLen} ${halfW * 2} ${halfLen * 2}`
    : `${-halfLen} ${-halfW} ${halfLen * 2} ${halfW * 2}`;
  return (
    <svg
      className={className}
      viewBox={vb}
      role="img"
      aria-label={title ?? `${design.cosmetic?.name ?? 'Car'} top view`}
    >
      <g transform={rotate ? `rotate(${rotate})` : undefined}>
        {art.shapes.map((s, i) => {
          switch (s.type) {
            case 'poly': {
              const pts: string[] = [];
              for (let k = 0; k < s.points.length; k += 2)
                pts.push(`${s.points[k]},${s.points[k + 1]}`);
              return (
                <polygon
                  key={i}
                  points={pts.join(' ')}
                  fill={s.fill}
                  opacity={s.alpha}
                  stroke={s.stroke?.color}
                  strokeWidth={s.stroke?.width}
                  strokeOpacity={s.stroke ? 0.9 : undefined}
                  strokeLinejoin={s.stroke ? 'round' : undefined}
                />
              );
            }
            case 'rect':
              return (
                <rect
                  key={i}
                  x={s.x}
                  y={s.y}
                  width={s.w}
                  height={s.h}
                  rx={s.r}
                  fill={s.fill}
                  opacity={s.alpha}
                />
              );
            case 'ellipse':
              return (
                <ellipse
                  key={i}
                  cx={s.x}
                  cy={s.y}
                  rx={s.rx}
                  ry={s.ry}
                  fill={s.fill}
                  opacity={s.alpha}
                />
              );
            case 'number':
              return (
                <g key={i} transform={`translate(${s.x} ${s.y}) rotate(${-rotate})`}>
                  <circle r={s.r} fill={s.fill} />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={(s.r * 1.25) / Math.max(1, s.text.length * 0.55)}
                    fontWeight={800}
                    fill={s.ink}
                    style={{ fontStretch: '80%' }}
                  >
                    {s.text}
                  </text>
                </g>
              );
          }
          return null;
        })}
      </g>
    </svg>
  );
}

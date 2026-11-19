export interface ChartDatum {
  label: string;
  value: number;
}

function niceTicks(min: number, max: number): number[] {
  if (!isFinite(min) || !isFinite(max)) return [0, 1];
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    return [min - pad, min, min + pad];
  }
  const mid = (min + max) / 2;
  return [min, mid, max];
}

export function LineChart({
  data,
  format,
  color = '#e10600',
  height = 220
}: {
  data: ChartDatum[];
  format?: (value: number) => string;
  color?: string;
  height?: number;
}) {
  const width = 600;
  const pad = { left: 46, right: 14, top: 16, bottom: 28 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const values = data.map((d) => d.value);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const span = rawMax - rawMin || Math.abs(rawMax) || 1;
  const min = rawMin - span * 0.12;
  const max = rawMax + span * 0.12;
  const ticks = niceTicks(min, max);
  const x = (i: number) => pad.left + (data.length === 1 ? innerW / 2 : (i / (data.length - 1)) * innerW);
  const y = (v: number) => pad.top + (1 - (v - min) / (max - min)) * innerH;
  const line = data.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(d.value).toFixed(1)}`).join(' ');
  const area = `${line} L${x(data.length - 1).toFixed(1)},${pad.top + innerH} L${x(0).toFixed(1)},${pad.top + innerH} Z`;
  const fmt = format ?? ((v: number) => v.toFixed(1));

  return (
    <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" preserveAspectRatio="none">
      {ticks.map((t, i) => (
        <g key={i}>
          <line
            x1={pad.left}
            x2={width - pad.right}
            y1={y(t)}
            y2={y(t)}
            stroke="currentColor"
            strokeOpacity={0.12}
            strokeDasharray="3 5"
          />
          <text x={pad.left - 8} y={y(t) + 4} textAnchor="end" className="chart-label">
            {fmt(t)}
          </text>
        </g>
      ))}
      <path d={area} fill={color} opacity={0.07} />
      <path d={line} fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
      {data.map((d, i) => (
        <circle key={i} cx={x(i)} cy={y(d.value)} r={3} fill={color} />
      ))}
      {data.length > 0 && (
        <text x={pad.left} y={height - 8} className="chart-label" textAnchor="start">
          {data[0].label}
        </text>
      )}
      {data.length > 1 && (
        <text x={width - pad.right} y={height - 8} className="chart-label" textAnchor="end">
          {data[data.length - 1].label}
        </text>
      )}
    </svg>
  );
}

export function BarChart({
  data,
  format,
  height = 220
}: {
  data: ChartDatum[];
  format?: (value: number) => string;
  height?: number;
}) {
  const width = 600;
  const pad = { left: 46, right: 14, top: 18, bottom: 30 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const max = Math.max(...data.map((d) => d.value), 1);
  const slot = innerW / Math.max(data.length, 1);
  const barW = Math.min(slot * 0.58, 64);
  const fmt = format ?? ((v: number) => String(Math.round(v)));

  return (
    <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" preserveAspectRatio="none">
      {[0, 0.5, 1].map((f) => (
        <line
          key={f}
          x1={pad.left}
          x2={width - pad.right}
          y1={pad.top + innerH * (1 - f)}
          y2={pad.top + innerH * (1 - f)}
          stroke="currentColor"
          strokeOpacity={0.12}
          strokeDasharray="3 5"
        />
      ))}
      {data.map((d, i) => {
        const h = (d.value / max) * innerH;
        const cx = pad.left + slot * i + slot / 2;
        return (
          <g key={i}>
            <rect
              x={cx - barW / 2}
              y={pad.top + innerH - h}
              width={barW}
              height={Math.max(h, 1)}
              rx={4}
              fill={i === data.length - 1 ? '#e10600' : '#3a3f4d'}
            />
            <text x={cx} y={pad.top + innerH - h - 6} textAnchor="middle" className="chart-label">
              {fmt(d.value)}
            </text>
            <text x={cx} y={height - 9} textAnchor="middle" className="chart-label">
              {d.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

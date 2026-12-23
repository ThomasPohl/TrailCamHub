import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BatteryChart } from './AdminView';
import { clockTime } from './text';

describe('BatteryChart tooltip', () => {
  const start = 1_000_000;
  const now = start + 10 * 86_400;
  const samples = [
    { at: start, batPercent: 90 },
    { at: start + 5 * 86_400, batPercent: 100, charging: true, chargeRate: 12.5 },
    { at: now, batPercent: 62 },
  ];

  function renderChart() {
    render(<BatteryChart label="Hub" samples={samples} now={now} />);
    const chart = screen.getByRole('img', { name: 'Hub: Akku 90 % → 62 %' });
    // jsdom has no layout; the chart starts 50 px from the left.
    vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue(new DOMRect(50, 0, 328, 72));
    return chart;
  }

  it('shows time and value of the sample under the pointer', () => {
    const chart = renderChart();
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.pointerMove(chart, { clientX: 60 });
    expect(screen.getByRole('tooltip')).toHaveTextContent(`90 % · ${clockTime(start, now)}`);

    fireEvent.pointerMove(chart, { clientX: 370 });
    expect(screen.getByRole('tooltip')).toHaveTextContent(`62 % · ${clockTime(now, now)}`);

    fireEvent.pointerLeave(chart);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('marks a value taken while charging', () => {
    const chart = renderChart();
    fireEvent.pointerMove(chart, { clientX: 214 });
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      `100 % (lädt, +12,5 %/h) · ${clockTime(start + 5 * 86_400, now)}`,
    );
  });
});

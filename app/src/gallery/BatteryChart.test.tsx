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

describe('BatteryChart temperature', () => {
  const now = 1_000_000;
  const sample = (hoursAgo: number, temperature?: number) => ({
    at: now - hoursAgo * 3600,
    batPercent: 80,
    ...(temperature !== undefined && { temperature }),
  });
  const lines = (container: HTMLElement) => container.querySelectorAll('.g-chart__temperature');

  it('draws the cell temperature of the hub and breaks the line where it is missing', () => {
    const { container } = render(
      <BatteryChart
        label="Hub"
        samples={[sample(4, 6.5), sample(3, -1.5), sample(2), sample(1, 0), sample(0, 3)]}
        now={now}
      />,
    );
    expect(
      screen.getByText('Akku-Temperatur: -1,5 °C bis 6,5 °C (gestrichelt: 0 °C)'),
    ).toBeInTheDocument();
    expect(lines(container)).toHaveLength(2);
    expect(container.querySelectorAll('.g-chart__freezing')).toHaveLength(1);

    const chart = screen.getByRole('img');
    vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 328, 118));
    fireEvent.pointerMove(chart, { clientX: 84 });
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      `80 % · -1,5 °C · ${clockTime(now - 3 * 3600, now)}`,
    );
    fireEvent.pointerMove(chart, { clientX: 164 });
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      `80 % · ${clockTime(now - 2 * 3600, now)}`,
    );
  });

  it('shows no strip without a sensor, nor for a camera', () => {
    const { container, rerender } = render(
      <BatteryChart label="Hub" samples={[sample(1), sample(0)]} now={now} />,
    );
    expect(lines(container)).toHaveLength(0);
    rerender(
      <BatteryChart label="Kamera" samples={[sample(1, 5), sample(0, 6)]} now={now} camera />,
    );
    expect(lines(container)).toHaveLength(0);
    expect(screen.queryByText(/Akku-Temperatur/)).toBeNull();
  });
});

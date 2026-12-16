import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from './App';
import { getToolIdFromUrl, sidebarTools } from './toolRegistry';

function getSidebarButton(label) {
  return screen.getAllByRole('button', { name: label })[0];
}

describe('App', () => {
  it('shows a loading fallback before lazy tool content resolves', async () => {
    const user = userEvent.setup();

    render(<App />);

    await user.click(getSidebarButton('Meeting Prep'));

    expect(screen.getByRole('status')).toHaveTextContent('Loading tool');
    expect(await screen.findByText('Agenda')).toBeInTheDocument();
  });

  it.each([
    {
      heading: 'Meeting Prep Assistant',
      sidebarLabel: 'Meeting Prep',
      contentText: 'Connect to Ollama',
    },
    {
      heading: 'Content Tone Adjuster',
      sidebarLabel: 'Tone Adjuster',
      contentText: 'Original copy',
    },
    {
      heading: 'Document OCR',
      sidebarLabel: 'Document OCR',
      contentText: 'Upload Documents for OCR',
    },
    {
      heading: 'Contour Segmenter',
      sidebarLabel: 'Contour Segmenter',
      contentText: 'Upload an image for contour segmentation',
    },
    {
      heading: 'Location Data Visualizer',
      sidebarLabel: 'Location Data',
      contentText: 'Upload your location data JSON file',
    },
  ])('renders $heading when selecting $sidebarLabel', async ({ heading, sidebarLabel, contentText }) => {
    const user = userEvent.setup();

    render(<App />);

    await user.click(getSidebarButton(sidebarLabel));

    expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
    expect(await screen.findByText(contentText)).toBeInTheDocument();
  });

  it('shows every sidebar-visible tool and updates the active heading for each one', async () => {
    const user = userEvent.setup();

    render(<App />);

    for (const tool of sidebarTools) {
      expect(screen.getAllByRole('button', { name: tool.sidebarLabel }).length).toBeGreaterThan(0);
    }

    for (const tool of sidebarTools) {
      await user.click(getSidebarButton(tool.sidebarLabel));

      expect(
        await screen.findByRole('heading', { level: 1, name: tool.title })
      ).toBeInTheDocument();
    }
  });

  it('opens the tool named in ?tool= and keeps the address bar in sync', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/?tool=tts');

    render(<App />);

    expect(screen.getByRole('heading', { level: 1, name: 'Text to Speech' })).toBeInTheDocument();

    await user.click(getSidebarButton('Base64 Tool'));
    expect(window.location.search).toBe('?tool=base64');

    await user.click(getSidebarButton('Simple Counter'));
    expect(window.location.search).toBe('');
  });

  it('falls back to the default tool for unknown deep links', () => {
    expect(getToolIdFromUrl('?tool=nope')).toBe('counter');
    expect(getToolIdFromUrl('?tool=tts')).toBe('tts');
  });
});

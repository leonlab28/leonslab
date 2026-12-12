/**
 * Single source of truth for the Lab Tools menu, the /lab-tools/ index and the
 * landing-page teaser. Add a tool here and it shows up everywhere.
 */
export interface LabTool {
  /** Path without language prefix, with trailing slash. */
  path: string;
  name: string;
  /** What it does, in one plain sentence. */
  desc: { de: string; en: string };
  /** Typical input → output, shown on the index page. */
  io: { de: string; en: string };
  isNew?: boolean;
}

export const labTools: LabTool[] = [
  {
    path: '/pdf-handler/',
    name: 'PDF Handler',
    desc: {
      de: 'PDFs zusammenfügen, Seiten sortieren, löschen, einzeln speichern und unterschreiben.',
      en: 'Merge PDFs, reorder, delete or save single pages, and sign them.',
    },
    io: { de: 'PDFs → ein PDF', en: 'PDFs → one PDF' },
    isNew: true,
  },
  {
    path: '/primer-design/',
    name: 'Primer Design',
    desc: {
      de: 'In-Fusion-Primer-Sets für Deletion, Tagging und Expression in P. aeruginosa.',
      en: 'In-Fusion primer sets for deletion, tagging and expression in P. aeruginosa.',
    },
    io: { de: 'Gen + Isolat → Primer, Plasmidkarte', en: 'Gene + isolate → primers, plasmid map' },
  },
  {
    path: '/lab-solutions/',
    name: 'Annealing Tool',
    desc: {
      de: 'Gemeinsame Annealing-Temperatur für bis zu vier PCR-Primer.',
      en: 'A shared annealing temperature for up to four PCR primers.',
    },
    io: { de: 'Primer → Ta', en: 'Primers → Ta' },
  },
  {
    path: '/plate-configurator/',
    name: 'Plate Configurator',
    desc: {
      de: 'Maßstabsgetreue Druckvorlagen für 24-, 48- und 96-Well-Platten.',
      en: 'True-to-scale print templates for 24-, 48- and 96-well plates.',
    },
    io: { de: 'Layout → Ausdruck', en: 'Layout → printout' },
  },
  {
    path: '/grid-tool/',
    name: 'Base to Base',
    desc: {
      de: 'Nukleotidsequenzen im Raster anzeigen, markieren und einfärben.',
      en: 'Display, mark and colour nucleotide sequences on a grid.',
    },
    io: { de: 'Sequenz → Raster', en: 'Sequence → grid' },
  },
  {
    path: '/elastase-assay/',
    name: 'Elastase Assay',
    desc: {
      de: 'Pipettiervolumina für den DQ-Elastin-Assay als PDF-Report.',
      en: 'Pipetting volumes for the DQ Elastin assay as a PDF report.',
    },
    io: { de: 'Probenzahl → Report', en: 'Sample count → report' },
  },
];

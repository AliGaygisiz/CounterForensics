declare module 'plotly.js-gl3d-dist-min' {
  export interface PlotlyTrace {
    type: 'surface';
    z: number[][];
    colorscale?: string;
    showscale?: boolean;
    contours?: {
      z?: {
        show?: boolean;
        usecolormap?: boolean;
        highlightcolor?: string;
        project?: {
          z?: boolean;
        };
      };
    };
    hovertemplate?: string;
  }

  export interface PlotlyLayout {
    title?: {
      text?: string;
      x?: number;
      font?: { color?: string; size?: number; family?: string };
    };
    autosize?: boolean;
    height?: number;
    margin?: { l?: number; r?: number; b?: number; t?: number };
    scene?: {
      xaxis?: {
        title?: { text?: string };
        showgrid?: boolean;
        backgroundcolor?: string;
        color?: string;
      };
      yaxis?: {
        title?: { text?: string };
        showgrid?: boolean;
        backgroundcolor?: string;
        color?: string;
      };
      zaxis?: {
        title?: { text?: string };
        showgrid?: boolean;
        gridcolor?: string;
        backgroundcolor?: string;
        color?: string;
      };
      camera?: {
        eye?: { x: number; y: number; z: number };
      };
      bgcolor?: string;
    };
    paper_bgcolor?: string;
    plot_bgcolor?: string;
    font?: { family?: string; color?: string; size?: number };
  }

  export interface PlotlyConfig {
    responsive?: boolean;
    displayModeBar?: boolean | 'hover';
    displaylogo?: boolean;
    modeBarButtonsToRemove?: string[];
  }

  export interface PlotlyGl3dModule {
    react(
      root: HTMLElement,
      data: PlotlyTrace[],
      layout?: PlotlyLayout,
      config?: PlotlyConfig,
    ): Promise<HTMLElement>;
    purge(root: HTMLElement): void;
    Plots: {
      resize(root: HTMLElement): void;
    };
  }

  const Plotly: PlotlyGl3dModule;
  export default Plotly;
}

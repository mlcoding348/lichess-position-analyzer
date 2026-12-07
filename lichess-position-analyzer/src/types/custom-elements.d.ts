import 'react';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'cg-board': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
      piece: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
      square: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

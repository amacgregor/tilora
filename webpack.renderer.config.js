const path = require('path');
const html = { test: /\.html$/, type: 'asset/resource', generator: { filename: '[name][ext]' } };

// Main renderer config
const mainRendererConfig = {
  devtool: false,
  mode: process.env.NODE_ENV === 'production' ? 'production' : 'development',
  entry: ['./src/renderer/index.html', './src/renderer/index.ts'],
  target: 'web',
  module: {
    rules: [html,
      {
        test: /\.ts$/,
        use: 'ts-loader',
        exclude: /node_modules/,
      },
      {
        test: /\.css$/,
        use: ['style-loader', 'css-loader'],
      },
    ],
  },
  resolve: {
    extensions: ['.ts', '.js'],
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
      '@renderer': path.resolve(__dirname, 'src/renderer'),
    },
  },
  output: {
    filename: 'index.js',
    path: path.resolve(__dirname, 'dist/renderer'),
  },
};

// Profile selector renderer config
const profileSelectorRendererConfig = {
  devtool: false,
  mode: process.env.NODE_ENV === 'production' ? 'production' : 'development',
  entry: ['./src/renderer/profile-selector.html', './src/renderer/profile-selector.ts'],
  target: 'web',
  module: {
    rules: [html,
      {
        test: /\.ts$/,
        use: 'ts-loader',
        exclude: /node_modules/,
      },
    ],
  },
  resolve: {
    extensions: ['.ts', '.js'],
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
      '@renderer': path.resolve(__dirname, 'src/renderer'),
    },
  },
  output: {
    filename: 'profile-selector.js',
    path: path.resolve(__dirname, 'dist/renderer'),
  },
};

module.exports = [mainRendererConfig, profileSelectorRendererConfig];

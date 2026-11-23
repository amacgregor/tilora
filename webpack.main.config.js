const path = require('path');

// Main process configuration
const mainConfig = {
  devtool: false,
  mode: process.env.NODE_ENV === 'production' ? 'production' : 'development',
  entry: './src/main/index.ts',
  target: 'electron-main',
  externals: { 'adm-zip': 'commonjs adm-zip', 'electron-chrome-extensions': 'commonjs electron-chrome-extensions' },
  module: {
    rules: [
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
      '@main': path.resolve(__dirname, 'src/main'),
    },
  },
  output: {
    filename: 'index.js',
    path: path.resolve(__dirname, 'dist/main'),
  },
  node: {
    __dirname: false,
    __filename: false,
  },
};

// Preload script configuration
const preloadConfig = {
  devtool: false,
  mode: process.env.NODE_ENV === 'production' ? 'production' : 'development',
  entry: './src/main/preload.ts',
  target: 'electron-preload',
  module: {
    rules: [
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
      '@main': path.resolve(__dirname, 'src/main'),
    },
  },
  output: {
    filename: 'preload.js',
    path: path.resolve(__dirname, 'dist/main'),
  },
  node: {
    __dirname: false,
    __filename: false,
  },
};

// Overlay preload script configuration
const overlayPreloadConfig = {
  devtool: false,
  mode: process.env.NODE_ENV === 'production' ? 'production' : 'development',
  entry: './src/main/overlay-preload.ts',
  target: 'electron-preload',
  module: {
    rules: [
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
      '@main': path.resolve(__dirname, 'src/main'),
    },
  },
  output: {
    filename: 'overlay-preload.js',
    path: path.resolve(__dirname, 'dist/main'),
  },
  node: {
    __dirname: false,
    __filename: false,
  },
};

// Profile selector preload script configuration
const profileSelectorPreloadConfig = {
  devtool: false,
  mode: process.env.NODE_ENV === 'production' ? 'production' : 'development',
  entry: './src/main/profile-selector-preload.ts',
  target: 'electron-preload',
  module: {
    rules: [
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
      '@main': path.resolve(__dirname, 'src/main'),
    },
  },
  output: {
    filename: 'profile-selector-preload.js',
    path: path.resolve(__dirname, 'dist/main'),
  },
  node: {
    __dirname: false,
    __filename: false,
  },
};

const tilePreloadConfig = {
  ...preloadConfig,
  entry: './src/main/tile-preload.ts',
  output: { ...preloadConfig.output, filename: 'tile-preload.js' },
};

const youtubeH264PreloadConfig = {
  ...preloadConfig,
  entry: './src/main/youtube-h264-preload.ts',
  output: { ...preloadConfig.output, filename: 'youtube-h264-preload.js' },
};

module.exports = [mainConfig, preloadConfig, overlayPreloadConfig, profileSelectorPreloadConfig, tilePreloadConfig, youtubeH264PreloadConfig];

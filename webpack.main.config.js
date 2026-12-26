const path = require('path');

// Main process configuration
const mainConfig = {
  devtool: false,
  mode: process.env.NODE_ENV === 'production' ? 'production' : 'development',
  entry: './src/main/bootstrap.ts',
  target: 'electron-main',
  externals: { 'adm-zip': 'commonjs adm-zip' },
  module: {
    rules: [
      { test: file => file === require.resolve('electron-chrome-extensions'), loader: require.resolve('./scripts/extension-router.cjs') },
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
      'electron-chrome-extensions$': require.resolve('electron-chrome-extensions'),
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

const crxWorker = { ...mainConfig, externals: {}, entry: './src/main/crx-worker.ts', output: { ...mainConfig.output, filename: 'crx-worker.js' } };
const keeperPrivacy = { ...preloadConfig, entry: './src/main/keeper-privacy-preload.ts', output: { ...preloadConfig.output, filename: 'keeper-privacy-preload.js' } };

const extensionFrame = { ...preloadConfig, entry: './src/main/extension-frame-preload.ts', output: { ...preloadConfig.output, filename: 'extension-frame-preload.js' } };

module.exports = [mainConfig, crxWorker, keeperPrivacy, extensionFrame, preloadConfig, profileSelectorPreloadConfig, tilePreloadConfig, youtubeH264PreloadConfig];

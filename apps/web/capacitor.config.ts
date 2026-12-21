import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.kinpay.app",
  appName: "KinPay",
  webDir: "dist",
  server: {
    androidScheme: "https",
  },
};

export default config;

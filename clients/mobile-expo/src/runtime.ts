// Install native WebCrypto before loading protocol modules that capture crypto.subtle.
import { install } from "react-native-quick-crypto";
install();

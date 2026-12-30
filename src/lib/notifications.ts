import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { supabase } from "./supabase";

// Como a notificação aparece quando o app está aberto
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

// Pede permissão, pega o Expo Push Token e salva na tabela profiles
export async function registerForPushNotificationsAsync(userId: string) {
  if (!Device.isDevice) return null;

  try {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", {
        name: "default",
        importance: Notifications.AndroidImportance.MAX,
      });
    }

    const { status: existingStatus } =
      await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;

    if (existingStatus !== "granted") {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }

    if (finalStatus !== "granted") return null;

    const tokenData = await Notifications.getExpoPushTokenAsync();
    const token = tokenData.data;

    if (token) {
      await supabase
        .from("profiles")
        .update({ expo_push_token: token })
        .eq("id", userId);
    }

    return token;
  } catch {
    // No Expo Go em versões recentes o push remoto pode falhar silenciosamente
    return null;
  }
}

// Envia uma notificação push para um usuário específico usando a API do Expo
export async function sendPushNotificationToUser(
  targetUserId: string | null,
  title: string,
  body: string
) {
  if (!targetUserId) return;

  try {
    const { data: profile } = await supabase
      .from("profiles")
      .select("expo_push_token")
      .eq("id", targetUserId)
      .maybeSingle();

    const token = profile?.expo_push_token;
    if (!token) return;

    await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Accept-encoding": "gzip, deflate",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: token,
        sound: "default",
        title,
        body,
      }),
    });
  } catch {
    // Falha silenciosa para não travar a criação/envio da tarefa
  }
}
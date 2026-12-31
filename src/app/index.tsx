import * as ImagePicker from "expo-image-picker";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  SafeAreaView,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import {
  registerForPushNotificationsAsync,
  sendPushNotificationToUser,
} from "../lib/notifications";
import { supabase } from "../lib/supabase";


type ActiveGroup = {
  id: string;
  name: string;
  invite_code: string;
  role: string;
  is_personal: boolean;
};

type GroupMember = {
  user_id: string;
  full_name: string;
  role: string;
};

type Task = {
  id: string;
  group_id: string;
  title: string;
  completed: boolean;
  is_daily: boolean;
  due_time: string | null;
  assigned_to: string | null;
  requires_photo: boolean;
  proof_photo_url: string | null;
  status: "pending" | "awaiting_approval" | "completed";
  created_by: string | null;
  created_at: string;
};

type Filter = "all" | "pending" | "completed";

export default function HomeScreen() {
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [activeGroup, setActiveGroup] = useState<ActiveGroup | null>(null);
  const [userGroups, setUserGroups] = useState<ActiveGroup[]>([]);
  const [joinModalVisible, setJoinModalVisible] = useState(false); 
  // opcional se quiser criar/entrar direto do menu

  const [members, setMembers] = useState<GroupMember[]>([]);
  const [groupName, setGroupName] = useState("");
  const [inviteCode, setInviteCode] = useState("");

  const [refreshing, setRefreshing] = useState(false);
  const [dueTimeNewTask, setDueTimeNewTask] = useState("");

  const [tasks, setTasks] = useState<Task[]>([]);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [isDailyNewTask, setIsDailyNewTask] = useState(false);
  const [requiresPhotoNewTask, setRequiresPhotoNewTask] = useState(false);
  const [selectedAssignee, setSelectedAssignee] = useState<string | null>(null);
  const [taskLoading, setTaskLoading] = useState(false);
  const [uploadingTaskId, setUploadingTaskId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");

  // Modal de criação da tarefa (abre ao clicar no "+")
  const [createModalVisible, setCreateModalVisible] = useState(false);

  // Modal para ver a foto e aprovar/recusar
  const [previewTask, setPreviewTask] = useState<Task | null>(null);

  // Menu lateral na direita
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    loadUserGroup();
  }, []);

  // Realtime: escuta mudanças na tabela tasks do grupo ativo
  useEffect(() => {
    if (!activeGroup?.id) return;

    const channel = supabase
      .channel(`tasks-group-${activeGroup.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "tasks",
          filter: `group_id=eq.${activeGroup.id}`,
        },
        (payload) => {
          if (payload.eventType === "INSERT") {
            const newTask = payload.new as Task;
            setTasks((prev) => {
              if (prev.some((t) => t.id === newTask.id)) return prev;
              return [newTask, ...prev];
            });
          } else if (payload.eventType === "UPDATE") {
            const updatedTask = payload.new as Task;
            setTasks((prev) =>
              prev.map((t) => (t.id === updatedTask.id ? updatedTask : t))
            );
          } else if (payload.eventType === "DELETE") {
            const deletedId = (payload.old as { id?: string })?.id;
            if (deletedId) {
              setTasks((prev) => prev.filter((t) => t.id !== deletedId));
            }
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [activeGroup?.id]);

  // Helper para apagar a foto do bucket task-proofs e liberar espaço
  async function deleteProofFromStorage(photoUrl: string | null) {
    if (!photoUrl) return;
    try {
      const marker = "/task-proofs/";
      const idx = photoUrl.indexOf(marker);
      if (idx === -1) return;
      const filePath = photoUrl.substring(idx + marker.length).split("?")[0];
      if (filePath) {
        await supabase.storage.from("task-proofs").remove([filePath]);
      }
    } catch {
      // Falha silenciosa para não travar a aprovação/exclusão da tarefa
    }
  }

  async function loadUserGroup(preferredGroupId?: string) {
    setLoading(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;
      setCurrentUserId(user.id);
      registerForPushNotificationsAsync(user.id);

      const { data: memberRows, error: memberError } = await supabase
        .from("group_members")
        .select("role, group_id")
        .eq("user_id", user.id);

      if (memberError) throw memberError;

      if (!memberRows || memberRows.length === 0) {
        setUserGroups([]);
        setActiveGroup(null);
        setMembers([]);
        setTasks([]);
        return;
      }

      const groupIds = memberRows.map((m) => m.group_id);
      const { data: groupsData, error: groupsError } = await supabase
        .from("groups")
        .select("id, name, invite_code, is_personal")
        .in("id", groupIds);

      if (groupsError) throw groupsError;

      const roleMap = new Map(memberRows.map((m) => [m.group_id, m.role]));
      const loadedGroups: ActiveGroup[] = (groupsData ?? []).map((g) => ({
        id: g.id,
        name: g.name,
        invite_code: g.invite_code,
        role: roleMap.get(g.id) ?? "member",
        is_personal: Boolean(g.is_personal),
      }));

      setUserGroups(loadedGroups);

      const targetGroup =
        loadedGroups.find((g) => g.id === (preferredGroupId ?? activeGroup?.id)) ??
        loadedGroups[0];

      setActiveGroup(targetGroup);
      await Promise.all([
        loadMembers(targetGroup.id),
        loadTasks(targetGroup.id),
      ]);
    } catch (err: any) {
      Alert.alert("Erro ao carregar grupos", err?.message ?? "Erro desconhecido");
    } finally {
      setLoading(false);
    }
  }

  async function handleSwitchGroup(group: ActiveGroup) {
    setMenuOpen(false);
    if (group.id === activeGroup?.id) return;

    setActiveGroup(group);
    setCreateModalVisible(false);
    setPreviewTask(null);
    await Promise.all([loadMembers(group.id), loadTasks(group.id)]);
  }

  async function loadMembers(groupId: string) {
    const { data: memberRows, error: membersError } = await supabase
      .from("group_members")
      .select("user_id, role")
      .eq("group_id", groupId);

    if (membersError || !memberRows) return;

    const userIds = memberRows.map((m) => m.user_id);
    if (userIds.length === 0) {
      setMembers([]);
      return;
    }

    const { data: profiles } = await supabase
      .from("profiles")
      .select("id, full_name")
      .in("id", userIds);

    const profileMap = new Map<string, string>();
    (profiles ?? []).forEach((p) => {
      profileMap.set(p.id, p.full_name);
    });

    const merged: GroupMember[] = memberRows.map((m) => ({
      user_id: m.user_id,
      role: m.role,
      full_name: profileMap.get(m.user_id) ?? "Membro",
    }));

    setMembers(merged);
  }

  async function loadTasks(groupId: string) {
    const { data, error } = await supabase
      .from("tasks")
      .select(
        "id, group_id, title, completed, is_daily, due_time, assigned_to, requires_photo, proof_photo_url, status, created_by, created_at"
      )
      .eq("group_id", groupId)
      .order("completed", { ascending: true })
      .order("is_daily", { ascending: false })
      .order("created_at", { ascending: false });

    if (error) {
      Alert.alert("Erro ao carregar tarefas", error.message);
      return;
    }

    setTasks((data as Task[]) ?? []);
  }

  async function handleRefresh() {
    if (!activeGroup) return;
    setRefreshing(true);
    await Promise.all([loadMembers(activeGroup.id), loadTasks(activeGroup.id)]);
    setRefreshing(false);
  }

  function handleDueTimeChange(text: string) {
  // Mantém apenas números e limita a 4 dígitos (HHMM)
  const digits = text.replace(/\D/g, "").slice(0, 4);

  if (digits.length >= 3) {
    setDueTimeNewTask(`${digits.slice(0, 2)}:${digits.slice(2)}`);
  } else {
    setDueTimeNewTask(digits);
  }
}

  function getMemberName(userId: string | null) {
    if (!userId) return null;
    const found = members.find((m) => m.user_id === userId);
    return found?.full_name ?? "Membro";
  }

  function handleOpenCreateModal() {
    const title = newTaskTitle.trim();
    if (!title) {
      Alert.alert("Atenção", "Digite o nome da tarefa antes de continuar.");
      return;
    }
    setCreateModalVisible(true);
  }

  async function handleConfirmAddTask() {
    if (!activeGroup) return;
    const title = newTaskTitle.trim();
    if (!title) return;

    setTaskLoading(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      const cleanedDueTime = dueTimeNewTask.trim() || null;

      const { data, error } = await supabase
        .from("tasks")
        .insert({
          group_id: activeGroup.id,
          title,
          is_daily: isDailyNewTask,
          due_time: cleanedDueTime,
          requires_photo: requiresPhotoNewTask,
          assigned_to: selectedAssignee,
          status: "pending",
          created_by: user?.id ?? null,
        })
        .select(
          "id, group_id, title, completed, is_daily, due_time, assigned_to, requires_photo, proof_photo_url, status, created_by, created_at"
        )
        .single();

      if (error) throw error;

      const created = data as Task;
      setTasks((prev) => {
        if (prev.some((t) => t.id === created.id)) return prev;
        return [created, ...prev];
      });

      if (selectedAssignee && selectedAssignee !== user?.id) {
        sendPushNotificationToUser(
          selectedAssignee,
          "Nova tarefa para você",
          `Você recebeu a tarefa: "${title}"`
        );
      }

      setNewTaskTitle("");
      setIsDailyNewTask(false);
      setRequiresPhotoNewTask(false);
      setSelectedAssignee(null);
      setDueTimeNewTask("");
      setCreateModalVisible(false);
    } catch (err: any) {
      Alert.alert("Erro ao criar tarefa", err?.message ?? "Erro desconhecido");
    } finally {
      setTaskLoading(false);
    }
  }

  async function handleTakeProofPhoto(task: Task) {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(
          "Permissão necessária",
          "Libere o acesso à câmera nas configurações do celular para comprovar a tarefa."
        );
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ["images"],
        quality: 0.4,
      });

      if (result.canceled || !result.assets?.[0]?.uri) return;

      setUploadingTaskId(task.id);
      const asset = result.assets[0];
      const fileExt = asset.uri.split(".").pop()?.toLowerCase() || "jpg";
      const filePath = `${task.group_id}/${task.id}-${Date.now()}.${fileExt}`;

      const response = await fetch(asset.uri);
      const arrayBuffer = await response.arrayBuffer();

      const { error: uploadError } = await supabase.storage
        .from("task-proofs")
        .upload(filePath, arrayBuffer, {
          contentType: asset.mimeType || "image/jpeg",
          upsert: true,
        });

      if (uploadError) throw uploadError;

      const { data: urlData } = supabase.storage
        .from("task-proofs")
        .getPublicUrl(filePath);

      const publicUrl = urlData.publicUrl;

      const { error: updateError } = await supabase
        .from("tasks")
        .update({
          proof_photo_url: publicUrl,
          status: "awaiting_approval",
          completed: false,
        })
        .eq("id", task.id);

      if (updateError) throw updateError;

      if (task.created_by && task.created_by !== currentUserId) {
        sendPushNotificationToUser(
          task.created_by,
          "Foto aguardando aprovação",
          `Enviaram a comprovação de "${task.title}"`
        );
      }

      setTasks((prev) =>
        prev.map((item) =>
          item.id === task.id
            ? {
                ...item,
                proof_photo_url: publicUrl,
                status: "awaiting_approval",
                completed: false,
              }
            : item
        )
      );
    } catch (err: any) {
      Alert.alert("Erro ao enviar foto", err?.message ?? "Erro desconhecido");
    } finally {
      setUploadingTaskId(null);
    }
  }

  async function handleApproveTask(task: Task) {
    if (task.created_by !== currentUserId) {
      Alert.alert(
        "Apenas quem direcionou",
        "Somente quem criou esta tarefa pode aprovar a comprovação."
      );
      return;
    }

    setPreviewTask(null);
    await deleteProofFromStorage(task.proof_photo_url);

    const { error } = await supabase
      .from("tasks")
      .update({
        completed: true,
        status: "completed",
        proof_photo_url: null,
      })
      .eq("id", task.id);

    if (error) {
      Alert.alert("Erro ao aprovar tarefa", error.message);
      return;
    }

    setTasks((prev) =>
      prev.map((item) =>
        item.id === task.id
          ? {
              ...item,
              completed: true,
              status: "completed",
              proof_photo_url: null,
            }
          : item
      )
    );
  }

  async function handleRejectTask(task: Task) {
    if (task.created_by !== currentUserId) {
      Alert.alert(
        "Apenas quem direcionou",
        "Somente quem criou esta tarefa pode recusar a comprovação."
      );
      return;
    }

    setPreviewTask(null);
    await deleteProofFromStorage(task.proof_photo_url);

    const { error } = await supabase
      .from("tasks")
      .update({
        completed: false,
        status: "pending",
        proof_photo_url: null,
      })
      .eq("id", task.id);

    if (error) {
      Alert.alert("Erro ao recusar foto", error.message);
      return;
    }

    setTasks((prev) =>
      prev.map((item) =>
        item.id === task.id
          ? {
              ...item,
              completed: false,
              status: "pending",
              proof_photo_url: null,
            }
          : item
      )
    );
  }

  async function handleToggleTask(task: Task) {
    if (task.requires_photo && !task.completed) {
      if (task.status === "awaiting_approval" && task.proof_photo_url) {
        setPreviewTask(task);
        return;
      }

      // Só quem recebeu a tarefa pode tirar/enviar a foto
      if (task.assigned_to && task.assigned_to !== currentUserId) {
        const assigneeName = getMemberName(task.assigned_to);
        Alert.alert(
          "Tarefa direcionada",
          `Somente @${assigneeName} pode enviar a foto de comprovação desta tarefa.`
        );
        return;
      }

      handleTakeProofPhoto(task);
      return;
    }

    const nextValue = !task.completed;
    const nextStatus = nextValue ? "completed" : "pending";

    setTasks((prev) =>
      prev.map((item) =>
        item.id === task.id
          ? { ...item, completed: nextValue, status: nextStatus }
          : item
      )
    );

    const { error } = await supabase
      .from("tasks")
      .update({ completed: nextValue, status: nextStatus })
      .eq("id", task.id);

    if (error) {
      Alert.alert("Erro ao atualizar tarefa", error.message);
      setTasks((prev) =>
        prev.map((item) => (item.id === task.id ? task : item))
      );
    }
  }

  async function handleDeleteTask(task: Task) {
    const canDelete =
      task.created_by === currentUserId || activeGroup?.role === "admin";

    if (!canDelete) {
      Alert.alert(
        "Sem permissão",
        "Somente quem criou esta tarefa ou um administrador do grupo pode excluí-la."
      );
      return;
    }

    Alert.alert(
      "Excluir tarefa",
      `Tem certeza que deseja excluir "${task.title}"?`,
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Excluir",
          style: "destructive",
          onPress: async () => {
            await deleteProofFromStorage(task.proof_photo_url);
            const { error } = await supabase
              .from("tasks")
              .delete()
              .eq("id", task.id);

            if (error) {
              Alert.alert("Erro ao excluir tarefa", error.message);
              return;
            }

            setTasks((prev) => prev.filter((item) => item.id !== task.id));
          },
        },
      ]
    );
  }

  async function handleLeaveGroup() {
    if (!activeGroup) return;

    Alert.alert(
      "Sair do grupo",
      `Tem certeza que deseja sair de "${activeGroup.name}"?`,
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Sair do grupo",
          style: "destructive",
          onPress: async () => {
            try {
              const {
                data: { user },
              } = await supabase.auth.getUser();
              if (!user) return;

              const { error } = await supabase
                .from("group_members")
                .delete()
                .eq("group_id", activeGroup.id)
                .eq("user_id", user.id);

              if (error) throw error;

              await loadUserGroup();

              //Limpar o estado do modal e dos inputs sempre que houver troca de modo
              setActiveGroup(null);
              setMembers([]);
              setTasks([]);
              setCreateModalVisible(false);
              setPreviewTask(null);
              setNewTaskTitle("");
              setIsDailyNewTask(false);
              setRequiresPhotoNewTask(false);
              setSelectedAssignee(null);
              setDueTimeNewTask("");

            } catch (err: any) {
              Alert.alert(
                "Erro ao sair do grupo",
                err?.message ?? "Erro desconhecido"
              );
            }
          },
        },
      ]
    );
  }

  async function handleShareCode() {
    if (!activeGroup) return;
    try {
      await Share.share({
        message: `Entre no grupo "${activeGroup.name}" do VIESMA usando o código: ${activeGroup.invite_code}`,
      });
    } catch {
      Alert.alert("Código de convite", activeGroup.invite_code);
    }
  }

  async function handleCreateGroup() {
    const trimmedName = groupName.trim();
    if (!trimmedName) {
      Alert.alert("Atenção", "Digite um nome para o grupo.");
      return;
    }

    setActionLoading(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Usuário não autenticado.");

      const generatedCode = Math.random()
        .toString(36)
        .substring(2, 8)
        .toUpperCase();

      const { data: groupRows, error: groupError } = await supabase.rpc(
        "create_group_with_admin",
        {
          p_group_name: trimmedName,
          p_invite_code: generatedCode,
          p_is_personal: false,
        }
      );

      if (groupError) throw groupError;
      const group = groupRows?.[0];
      if (!group) throw new Error("Não foi possível criar o grupo.");

      const newGroup = {
        id: group.id,
        name: group.name,
        invite_code: group.invite_code,
        role: "admin",
        is_personal: Boolean(group.is_personal),
      };
      setActiveGroup(newGroup);
      setGroupName("");
      setUserGroups((prev) =>
        prev.some((g) => g.id === newGroup.id) ? prev : [...prev, newGroup]
      );
      await Promise.all([loadMembers(newGroup.id), loadTasks(newGroup.id)]);
    } catch (err: any) {
      Alert.alert("Erro ao criar grupo", err?.message ?? "Erro desconhecido");
    } finally {
      setActionLoading(false);
    }
  }

  async function handleStartSoloMode() {
    // 1. Verifica se o usuário já possui um espaço pessoal carregado
    const existingPersonal = userGroups.find((g) => g.is_personal);
    if (existingPersonal) {
      await handleSwitchGroup(existingPersonal);
      return;
    }

    setActionLoading(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Usuário não autenticado.");

      const generatedCode = Math.random()
        .toString(36)
        .substring(2, 8)
        .toUpperCase();

      const { data: groupRows, error: groupError } = await supabase.rpc(
        "create_group_with_admin",
        {
          p_group_name: "Minhas tarefas",
          p_invite_code: generatedCode,
          p_is_personal: true,
        }
      );

      if (groupError) throw groupError;
      const group = groupRows?.[0];
      if (!group) throw new Error("Não foi possível criar o espaço pessoal.");

      const soloGroup: ActiveGroup = {
        id: group.id,
        name: group.name,
        invite_code: group.invite_code,
        role: "admin",
        is_personal: true,
      };
      setUserGroups((prev) =>
        prev.some((g) => g.id === soloGroup.id) ? prev : [...prev, soloGroup]
      );
      setActiveGroup(soloGroup);
      await Promise.all([loadMembers(soloGroup.id), loadTasks(soloGroup.id)]);
    } catch (err: any) {
      Alert.alert(
        "Erro ao criar espaço pessoal",
        err?.message ?? "Erro desconhecido"
      );
    } finally {
      setActionLoading(false);
    }
  }

  async function handleJoinGroup() {
    const code = inviteCode.trim().toUpperCase();
    if (!code) {
      Alert.alert("Atenção", "Digite o código de convite.");
      return;
    }

    setActionLoading(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Usuário não autenticado.");

      const { data: groupRows, error: groupError } = await supabase.rpc(
        "find_group_by_invite_code",
        { code }
      );

      if (groupError) throw groupError;
      const group = groupRows?.[0] ?? null;

      if (!group) throw new Error("Código de convite não encontrado.");

      const { error: memberError } = await supabase
        .from("group_members")
        .insert({
          group_id: group.id,
          user_id: user.id,
          role: "member",
        });

      if (memberError) throw memberError;

      const joinedGroup: ActiveGroup = {
        id: group.id,
        name: group.name,
        invite_code: group.invite_code,
        role: "member",
        is_personal: Boolean(group.is_personal),
      };
      setActiveGroup(joinedGroup);
      setInviteCode("");

      setUserGroups((prev) =>
        prev.some((g) => g.id === joinedGroup.id) ? prev : [...prev, joinedGroup]
      );

      await Promise.all([
        loadMembers(joinedGroup.id),
        loadTasks(joinedGroup.id),
      ]);
    } catch (err: any) {
      Alert.alert("Erro ao entrar no grupo", err?.message ?? "Erro desconhecido");
    } finally {
      setActionLoading(false);
    }
  }

  async function handleLogout() {
    Alert.alert("Sair da conta", "Tem certeza que deseja sair da sua conta?", [
      { text: "Cancelar", style: "cancel" },
      {
        text: "Sair",
        style: "destructive",
        onPress: async () => {
          await supabase.auth.signOut();
        },
      },
    ]);
  }

  async function handleDeleteAccount() {
    Alert.alert(
      "Excluir conta",
      "Tem certeza? Sua conta e seu acesso aos grupos serão removidos permanentemente. Essa ação não pode ser desfeita.",
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Excluir conta",
          style: "destructive",
          onPress: async () => {
            try {
              const { error } = await supabase.rpc("delete_own_account");
              if (error) throw error;
              await supabase.auth.signOut();
            } catch (err: any) {
              Alert.alert(
                "Erro ao excluir conta",
                err?.message ?? "Erro desconhecido"
              );
            }
          },
        },
      ]
    );
  }

  if (loading) {
    return (
      <View style={styles.centerContainer}>
        <ActivityIndicator size="large" color="#000000" />
      </View>
    );
  }

  if (!activeGroup) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.noGroupHeader}>
          <TouchableOpacity
            style={styles.menuButton}
            onPress={() => setMenuOpen(true)}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Text style={styles.menuButtonText}>⋮</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.centerContainer}>
          <View style={styles.card}>
            <Text style={styles.title}>Seu grupo</Text>
            <Text style={styles.subtitle}>
              Crie um grupo novo ou entre usando o código de convite.
            </Text>

            <Text style={styles.sectionTitle}>Criar novo grupo</Text>
            <TextInput
              style={styles.input}
              placeholder="Ex: Equipe X / Família Y"
              placeholderTextColor="#9ca3af"
              value={groupName}
              onChangeText={setGroupName}
            />
            <TouchableOpacity
              style={[styles.primaryButton, actionLoading && styles.disabled]}
              onPress={handleCreateGroup}
              disabled={actionLoading}
            >
              <Text style={styles.buttonText}>
                {actionLoading ? "Carregando..." : "Criar grupo"}
              </Text>
            </TouchableOpacity>

            <View style={styles.divider} />

            <Text style={styles.sectionTitle}>Entrar com código</Text>
            <TextInput
              style={styles.input}
              placeholder="Ex: AB12CD"
              placeholderTextColor="#9ca3af"
              value={inviteCode}
              onChangeText={setInviteCode}
              autoCapitalize="characters"
              maxLength={6}
            />
            <TouchableOpacity
              style={[styles.primaryButton, actionLoading && styles.disabled]}
              onPress={handleJoinGroup}
              disabled={actionLoading}
            >
              <Text style={styles.buttonText}>Entrar no grupo</Text>
            </TouchableOpacity>

            <View style={styles.divider} />

            <TouchableOpacity
              style={[styles.soloButton, actionLoading && styles.disabled]}
              onPress={handleStartSoloMode}
              disabled={actionLoading}
            >
              <Text style={styles.soloButtonText}>
                Usar só pra mim (Modo pessoal)
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Menu lateral também funciona aqui */}
        <Modal
          visible={menuOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setMenuOpen(false)}
        >
          <TouchableOpacity
            style={styles.drawerBackdrop}
            activeOpacity={1}
            onPress={() => setMenuOpen(false)}
          >
            <TouchableOpacity
              style={styles.drawerPanel}
              activeOpacity={1}
              onPress={() => {}}
            >
              <View style={styles.drawerHeader}>
                <Text style={styles.drawerTitle}>Opções</Text>
                <TouchableOpacity onPress={() => setMenuOpen(false)}>
                  <Text style={styles.drawerClose}>✕</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.drawerDivider} />

              <TouchableOpacity
                style={styles.drawerItem}
                onPress={() => {
                  setMenuOpen(false);
                  handleLogout();
                }}
              >
                <Text style={styles.drawerItemText}>Sair da conta</Text>
              </TouchableOpacity>

              <View style={styles.drawerFooter}>
                <TouchableOpacity
                  style={styles.drawerDeleteItem}
                  onPress={() => {
                    setMenuOpen(false);
                    handleDeleteAccount();
                  }}
                >
                  <Text style={styles.drawerDeleteText}>
                    Excluir minha conta
                  </Text>
                </TouchableOpacity>
              </View>
            </TouchableOpacity>
          </TouchableOpacity>
        </Modal>
      </SafeAreaView>
    );
  }

  const pendingCount = tasks.filter((t) => !t.completed).length;
  const filteredTasks = tasks.filter((t) => {
    if (filter === "pending") return !t.completed;
    if (filter === "completed") return t.completed;
    return true;
  });

  const canApprovePreview = previewTask?.created_by === currentUserId;

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={styles.container}>
          {/* Cabeçalho minimalista */}
          <View style={styles.header}>
            <View>
              <Text style={styles.groupLabel}>
                {activeGroup.is_personal
                  ? "ESPAÇO PESSOAL"
                  : `GRUPO ATIVO • ${members.length} ${
                      members.length === 1 ? "membro" : "membros"
                    }`}
              </Text>
              <Text style={styles.groupName}>{activeGroup.name}</Text>
            </View>
            <TouchableOpacity
              style={styles.menuButton}
              onPress={() => setMenuOpen(true)}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Text style={styles.menuButtonText}>☰</Text>
            </TouchableOpacity>
          </View>

          {/* Card do código de convite */}
          {!activeGroup.is_personal && (
            <View style={styles.inviteCard}>
              <View>
                <Text style={styles.codeLabel}>Código de convite</Text>
                <Text style={styles.codeValue}>{activeGroup.invite_code}</Text>
              </View>
              <TouchableOpacity style={styles.shareButton} onPress={handleShareCode}>
                <Text style={styles.shareButtonText}>Convidar</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Campo de nova tarefa (opções abrem ao clicar no "+") */}
          <View style={styles.addTaskRow}>
            <TextInput
              style={styles.taskInput}
              placeholder="Adicionar nova tarefa..."
              placeholderTextColor="#9ca3af"
              value={newTaskTitle}
              onChangeText={setNewTaskTitle}
              onSubmitEditing={handleOpenCreateModal}
              returnKeyType="done"
            />
            <TouchableOpacity
              style={styles.addButton}
              onPress={handleOpenCreateModal}
            >
              <Text style={styles.addButtonText}>+</Text>
            </TouchableOpacity>
          </View>

          {/* Filtros rápidos */}
          <View style={styles.filterRow}>
            {(
              [
                { key: "all", label: "Todas" },
                { key: "pending", label: `Pendentes (${pendingCount})` },
                { key: "completed", label: "Concluídas" },
              ] as { key: Filter; label: string }[]
            ).map((item) => (
              <TouchableOpacity
                key={item.key}
                style={[
                  styles.filterPill,
                  filter === item.key && styles.filterPillActive,
                ]}
                onPress={() => setFilter(item.key)}
              >
                <Text
                  style={[
                    styles.filterPillText,
                    filter === item.key && styles.filterPillTextActive,
                  ]}
                >
                  {item.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* Lista de tarefas */}
          <FlatList
            data={filteredTasks}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
            refreshing={refreshing}
            onRefresh={handleRefresh}
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>Nenhuma tarefa por aqui.</Text>
                <Text style={styles.emptySubtext}>
                  Adicione uma tarefa ou troque o filtro acima.
                </Text>
              </View>
            }
            renderItem={({ item }) => {
              const assigneeName = getMemberName(item.assigned_to);
              const isUploading = uploadingTaskId === item.id;
              const isAwaiting = item.status === "awaiting_approval";
              const canDelete = 
                item.created_by === currentUserId || 
                                    activeGroup.role === "admin";

              return (
                <View style={styles.taskCard}>
                  <TouchableOpacity
                    style={styles.taskMain}
                    onPress={() => handleToggleTask(item)}
                    disabled={isUploading}
                  >
                    <View
                      style={[
                        styles.checkbox,
                        item.completed && styles.checkboxChecked,
                        isAwaiting && styles.checkboxAwaiting,
                      ]}
                    >
                      {isUploading ? (
                        <ActivityIndicator size="small" color="#000000" />
                      ) : item.completed ? (
                        <Text style={styles.checkmark}>✓</Text>
                      ) : isAwaiting ? (
                        <Text style={styles.awaitingMark}>!</Text>
                      ) : null}
                    </View>
                    <View style={styles.taskInfo}>
                      <Text
                        style={[
                          styles.taskTitle,
                          item.completed && styles.taskTitleCompleted,
                        ]}
                      >
                        {item.title}
                      </Text>
                      <View style={styles.badgesRow}>
                        {item.is_daily && (
                          <View style={styles.dailyBadge}>
                            <Text style={styles.dailyBadgeText}>Diária</Text>
                          </View>
                        )}
                        {item.due_time && (
                          <View style={styles.dailyBadge}>
                            <Text style={styles.dailyBadgeText}>{item.due_time}</Text>
                          </View>
                        )}
                        {item.requires_photo && !item.completed && (
                          <View style={styles.dailyBadge}>
                            <Text style={styles.dailyBadgeText}>
                              {isAwaiting ? "Aguardando aprovação" : "Foto"}
                            </Text>
                          </View>
                        )}
                        {assigneeName && (
                          <View style={styles.assigneeBadge}>
                            <Text style={styles.assigneeBadgeText}>
                              @{assigneeName}
                            </Text>
                          </View>
                        )}
                      </View>
                    </View>
                  </TouchableOpacity>

                  <View style={styles.cardRightActions}>
                    {isAwaiting && item.proof_photo_url && (
                      <TouchableOpacity
                        style={styles.reviewButton}
                        onPress={() => setPreviewTask(item)}
                      >
                        <Text style={styles.reviewButtonText}>Ver foto</Text>
                      </TouchableOpacity>
                    )}
                    {canDelete && (
                      <TouchableOpacity
                        onPress={() => handleDeleteTask(item)}
                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                      >
                        <Text style={styles.deleteText}>Excluir</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              );
            }}
          />
        </View>

        {/* Modal de opções ao clicar em "+" */}
        <Modal
          visible={createModalVisible}
          transparent
          animationType="fade"
          onRequestClose={() => setCreateModalVisible(false)}
        >
          <View style={styles.modalBackdrop}>
            <View style={styles.modalCard}>
              <Text style={styles.modalTitle}>Opções da tarefa</Text>
              <Text style={styles.modalSubtitle}>"{newTaskTitle.trim()}"</Text>

              <Text style={styles.modalSectionLabel}>Configurações</Text>
              <View style={styles.modalChipsRow}>
                <TouchableOpacity
                  style={[
                    styles.optionChip,
                    isDailyNewTask && styles.optionChipActive,
                  ]}
                  onPress={() => setIsDailyNewTask((prev) => !prev)}
                >
                  <Text
                    style={[
                      styles.optionChipText,
                      isDailyNewTask && styles.optionChipTextActive,
                    ]}
                  >
                    {isDailyNewTask ? "✓ Diária" : "Diária"}
                  </Text>
                </TouchableOpacity>

                {!activeGroup.is_personal && (
                  <TouchableOpacity
                    style={[
                      styles.optionChip,
                      requiresPhotoNewTask && styles.optionChipActive,
                    ]}
                    onPress={() => setRequiresPhotoNewTask((prev) => !prev)}
                  >
                    <Text
                      style={[
                        styles.optionChipText,
                        requiresPhotoNewTask && styles.optionChipTextActive,
                      ]}
                    >
                      {requiresPhotoNewTask ? "✓ Exigir foto" : "Exigir foto"}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>

              <Text style={styles.modalSectionLabel}>Horário (opcional)</Text>
              <TextInput
                style={styles.input}
                placeholder="Digite o horário da tarefa"
                placeholderTextColor="#9ca3af"
                value={dueTimeNewTask}
                onChangeText={handleDueTimeChange}
                keyboardType="number-pad"
                maxLength={5}
              />

              {!activeGroup.is_personal && (
                <>
                  <Text style={styles.modalSectionLabel}>Responsável</Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.modalChipsRow}
                    style={styles.modalMembersScroll}
                  >
                    <TouchableOpacity
                      style={[
                        styles.optionChip,
                        selectedAssignee === null && styles.optionChipActive,
                      ]}
                      onPress={() => setSelectedAssignee(null)}
                    >
                      <Text
                        style={[
                          styles.optionChipText,
                          selectedAssignee === null && styles.optionChipTextActive,
                        ]}
                      >
                        Qualquer um
                      </Text>
                    </TouchableOpacity>

                    {members.map((member) => {
                      const isSelected = selectedAssignee === member.user_id;
                      return (
                        <TouchableOpacity
                          key={member.user_id}
                          style={[
                            styles.optionChip,
                            isSelected && styles.optionChipActive,
                          ]}
                          onPress={() =>
                            setSelectedAssignee(isSelected ? null : member.user_id)
                          }
                        >
                          <Text
                            style={[
                              styles.optionChipText,
                              isSelected && styles.optionChipTextActive,
                            ]}
                          >
                            @{member.full_name}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                </>
              )}

              <View style={styles.modalButtons}>
                <TouchableOpacity
                  style={styles.rejectButton}
                  onPress={() => setCreateModalVisible(false)}
                >
                  <Text style={styles.rejectButtonText}>Cancelar</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.approveButton, taskLoading && styles.disabled]}
                  onPress={handleConfirmAddTask}
                  disabled={taskLoading}
                >
                  <Text style={styles.approveButtonText}>
                    {taskLoading ? "Criando..." : "Criar tarefa"}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
        
        {/* Modal de visualização da foto para aprovar/recusar */}
        <Modal
          visible={previewTask !== null}
          transparent
          animationType="fade"
          onRequestClose={() => setPreviewTask(null)}
        >
          <View style={styles.modalBackdrop}>
            <View style={styles.modalCard}>
              <Text style={styles.modalTitle}>Comprovação</Text>
              <Text style={styles.modalSubtitle}>{previewTask?.title}</Text>

              {previewTask?.proof_photo_url && (
                <Image
                  source={{ uri: previewTask.proof_photo_url }}
                  style={styles.proofImage}
                  resizeMode="cover"
                />
              )}

              {canApprovePreview ? (
                <>
                  <Text style={styles.storageNote}>
                    Ao aprovar ou recusar, a foto é apagada automaticamente para
                    não ocupar espaço.
                  </Text>
                  <View style={styles.modalButtons}>
                    <TouchableOpacity
                      style={styles.rejectButton}
                      onPress={() =>
                        previewTask && handleRejectTask(previewTask)
                      }
                    >
                      <Text style={styles.rejectButtonText}>Recusar</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.approveButton}
                      onPress={() =>
                        previewTask && handleApproveTask(previewTask)
                      }
                    >
                      <Text style={styles.approveButtonText}>Aprovar</Text>
                    </TouchableOpacity>
                  </View>
                </>
              ) : (
                <Text style={styles.storageNote}>
                  Aguardando aprovação de quem direcionou esta tarefa.
                </Text>
              )}

              <TouchableOpacity
                style={styles.closeModalLink}
                onPress={() => setPreviewTask(null)}
              >
                <Text style={styles.closeModalLinkText}>Fechar</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>
        {/* Menu lateral na direita */}
        <Modal
          visible={menuOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setMenuOpen(false)}
        >
          <TouchableOpacity
            style={styles.drawerBackdrop}
            activeOpacity={1}
            onPress={() => setMenuOpen(false)}
          >
            <TouchableOpacity
              style={styles.drawerPanel}
              activeOpacity={1}
              onPress={() => {}}
            >
              <View style={styles.drawerHeader}>
                <Text style={styles.drawerTitle}>Opções</Text>
                <TouchableOpacity onPress={() => setMenuOpen(false)}>
                  <Text style={styles.drawerClose}>✕</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.drawerDivider} />

              <Text style={styles.drawerSectionTitle}>Meus grupos</Text>
              {userGroups.map((group) => {
                const isActive = group.id === activeGroup.id;
                return (
                  <TouchableOpacity
                    key={group.id}
                    style={[
                      styles.drawerGroupItem,
                      isActive && styles.drawerGroupItemActive,
                    ]}
                    onPress={() => handleSwitchGroup(group)}
                  >
                    <Text
                      style={[
                        styles.drawerGroupText,
                        isActive && styles.drawerGroupTextActive,
                      ]}
                    >
                      {group.is_personal ? "Pessoal" : group.name}
                    </Text>
                  </TouchableOpacity>
                  
                );
              })}

              <TouchableOpacity
                style={styles.drawerAddGroupButton}
                onPress={() => {
                  setMenuOpen(false);
                  setActiveGroup(null);
                }}
              >
                <Text style={styles.drawerAddGroupText}>
                  + Criar ou entrar em outro grupo
                </Text>
              </TouchableOpacity>

              <View style={styles.drawerDivider} />

              {!activeGroup.is_personal && (
                <TouchableOpacity
                  style={styles.drawerItem}
                  onPress={() => {
                    setMenuOpen(false);
                    handleLeaveGroup();
                  }}
                >
                  <Text style={styles.drawerItemText}>Sair do grupo</Text>
                </TouchableOpacity>
              )}

              <TouchableOpacity
                style={styles.drawerItem}
                onPress={() => {
                  setMenuOpen(false);
                  handleLogout();
                }}
              >
                <Text style={styles.drawerItemText}>Fazer logout</Text>
              </TouchableOpacity>

              <View style={styles.drawerFooter}>
                <TouchableOpacity
                  style={styles.drawerDeleteItem}
                  onPress={() => {
                    setMenuOpen(false);
                    handleDeleteAccount();
                  }}
                >
                  <Text style={styles.drawerDeleteText}>
                    Excluir minha conta
                  </Text>
                </TouchableOpacity>
              </View>
            </TouchableOpacity>
          </TouchableOpacity>
        </Modal>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  safeArea: {
    flex: 1,
    backgroundColor: "#f3f4f6",
  },
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    backgroundColor: "#f3f4f6",
    padding: 24,
  },
  container: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 16,
  },
  card: {
    backgroundColor: "#ffffff",
    borderRadius: 16,
    padding: 24,
    width: "100%",
    maxWidth: 400,
    alignSelf: "center",
    shadowColor: "#000",
    shadowOpacity: 0.05,
    shadowRadius: 10,
    elevation: 2,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  groupLabel: {
    fontSize: 15,
    fontWeight: "700",
    color: "#6b7280",
    letterSpacing: 1,
  },
  groupName: {
    fontSize: 24,
    fontWeight: "bold",
    color: "#000000",
  },
  leavePill: {
    backgroundColor: "#e5e7eb",
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 999,
  },
  leavePillText: {
    color: "#111827",
    fontWeight: "600",
    fontSize: 12,
  },
  logoutPill: {
    backgroundColor: "#000000",
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 999,
  },
  logoutPillText: {
    color: "#ffffff",
    fontWeight: "600",
    fontSize: 12,
  },
  inviteCard: {
    backgroundColor: "#ffffff",
    borderRadius: 14,
    padding: 16,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#e5e7eb",
    marginBottom: 14,
  },
  codeLabel: {
    fontSize: 12,
    color: "#6b7280",
    marginBottom: 2,
  },
  codeValue: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#000000",
    letterSpacing: 3,
  },
  shareButton: {
    backgroundColor: "#000000",
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 10,
  },
  shareButtonText: {
    color: "#ffffff",
    fontWeight: "600",
    fontSize: 13,
  },
  addTaskRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 12,
  },
  taskInput: {
    flex: 1,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e5e7eb",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: "#111827",
  },
  addButton: {
    backgroundColor: "#000000",
    width: 48,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
  },
  addButtonText: {
    color: "#ffffff",
    fontSize: 24,
    fontWeight: "600",
    lineHeight: 26,
  },
  optionChip: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: "#e5e7eb",
  },
  optionChipActive: {
    backgroundColor: "#000000",
  },
  optionChipText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#374151",
  },
  optionChipTextActive: {
    color: "#ffffff",
  },
  filterRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 12,
  },
  filterPill: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 999,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e5e7eb",
  },
  filterPillActive: {
    backgroundColor: "#000000",
    borderColor: "#000000",
  },
  filterPillText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#4b5563",
  },
  filterPillTextActive: {
    color: "#ffffff",
  },
  listContent: {
    paddingBottom: 24,
  },
  taskCard: {
    backgroundColor: "#ffffff",
    borderRadius: 12,
    padding: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
    borderWidth: 1,
    borderColor: "#e5e7eb",
  },
  taskMain: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
    marginRight: 10,
  },
  taskInfo: {
    flex: 1,
    gap: 4,
  },
  badgesRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: "#000000",
    marginRight: 12,
    justifyContent: "center",
    alignItems: "center",
  },
  checkboxChecked: {
    backgroundColor: "#000000",
  },
  checkboxAwaiting: {
    borderColor: "#6b7280",
    backgroundColor: "#e5e7eb",
  },
  checkmark: {
    color: "#ffffff",
    fontSize: 13,
    fontWeight: "bold",
  },
  awaitingMark: {
    color: "#000000",
    fontSize: 13,
    fontWeight: "bold",
  },
  taskTitle: {
    fontSize: 15,
    color: "#111827",
  },
  taskTitleCompleted: {
    textDecorationLine: "line-through",
    color: "#9ca3af",
  },
  dailyBadge: {
    backgroundColor: "#f3f4f6",
    borderWidth: 1,
    borderColor: "#d1d5db",
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  dailyBadgeText: {
    fontSize: 10,
    fontWeight: "700",
    color: "#111827",
    textTransform: "uppercase",
  },
  assigneeBadge: {
    backgroundColor: "#111827",
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  assigneeBadgeText: {
    fontSize: 10,
    fontWeight: "700",
    color: "#ffffff",
  },
  cardRightActions: {
    alignItems: "center",
    gap: 6,
  },
  reviewButton: {
    backgroundColor: "#000000",
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 6,
  },
  reviewButtonText: {
    color: "#ffffff",
    fontSize: 11,
    fontWeight: "600",
  },
  deleteText: {
    color: "#6b7280",
    fontSize: 12,
    fontWeight: "600",
  },
  emptyBox: {
    paddingVertical: 40,
    alignItems: "center",
  },
  emptyText: {
    fontSize: 15,
    fontWeight: "600",
    color: "#374151",
    marginBottom: 4,
  },
  emptySubtext: {
    fontSize: 13,
    color: "#9ca3af",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.65)",
    justifyContent: "center",
    padding: 20,
  },
  modalCard: {
    backgroundColor: "#ffffff",
    borderRadius: 16,
    padding: 20,
    width: "100%",
    maxWidth: 400,
    alignSelf: "center",
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "bold",
    color: "#000000",
    textAlign: "center",
  },
  modalSubtitle: {
    fontSize: 14,
    color: "#4b5563",
    textAlign: "center",
    marginTop: 4,
    marginBottom: 16,
  },
  modalSectionLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: "#6b7280",
    textTransform: "uppercase",
    marginBottom: 8,
  },
  modalChipsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 16,
  },
  modalMembersScroll: {
    marginBottom: 16,
  },
  proofImage: {
    width: "100%",
    height: 280,
    borderRadius: 12,
    backgroundColor: "#e5e7eb",
  },
  storageNote: {
    fontSize: 12,
    color: "#6b7280",
    textAlign: "center",
    marginTop: 12,
    marginBottom: 14,
  },
  modalButtons: {
    flexDirection: "row",
    gap: 10,
  },
  rejectButton: {
    flex: 1,
    backgroundColor: "#e5e7eb",
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: "center",
  },
  rejectButtonText: {
    color: "#111827",
    fontWeight: "700",
    fontSize: 14,
  },
  approveButton: {
    flex: 1,
    backgroundColor: "#000000",
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: "center",
  },
  approveButtonText: {
    color: "#ffffff",
    fontWeight: "700",
    fontSize: 14,
  },
  closeModalLink: {
    alignItems: "center",
    marginTop: 12,
  },
  closeModalLinkText: {
    color: "#6b7280",
    fontSize: 13,
    fontWeight: "600",
  },
  title: {
    fontSize: 24,
    fontWeight: "bold",
    color: "#111827",
    textAlign: "center",
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 14,
    color: "#6b7280",
    textAlign: "center",
    marginBottom: 20,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: "#374151",
    marginBottom: 8,
  },
  input: {
    backgroundColor: "#f9fafb",
    borderWidth: 1,
    borderColor: "#e5e7eb",
    borderRadius: 10,
    padding: 12,
    fontSize: 16,
    color: "#111827",
    marginBottom: 10,
  },
  primaryButton: {
    backgroundColor: "#000000",
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: "center",
  },
  buttonText: {
    color: "#ffffff",
    fontWeight: "700",
    fontSize: 15,
  },
  disabled: {
    opacity: 0.7,
  },
  divider: {
    height: 1,
    backgroundColor: "#e5e7eb",
    marginVertical: 20,
  },
  logoutLink: {
    alignItems: "center",
    marginTop: 20,
  },
  logoutLinkText: {
    color: "#000000",
    fontWeight: "600",
    fontSize: 14,
  },
  soloButton: {
    backgroundColor: "#f3f4f6",
    borderWidth: 1,
    borderColor: "#111827",
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: "center",
  },
  soloButtonText: {
    color: "#111827",
    fontWeight: "700",
    fontSize: 15,
  },
  deleteAccountLink: {
    alignItems: "center",
    marginTop: 12,
  },
  deleteAccountLinkText: {
    color: "#dc2626",
    fontWeight: "600",
    fontSize: 13,
  },
  menuButton: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e5e7eb",
    justifyContent: "center",
    alignItems: "center",
  },
  menuButtonText: {
    fontSize: 20,
    fontWeight: "700",
    color: "#000000",
    lineHeight: 20,
    paddingTop: 5,
  },
  drawerBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.4)",
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  drawerPanel: {
    width: "75%",
    maxWidth: 300,
    height: "100%",
    backgroundColor: "#ffffff",
    paddingTop: 60,
    paddingHorizontal: 20,
    paddingBottom: 32,
  },
  drawerHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  drawerTitle: {
    fontSize: 22,
    fontWeight: "bold",
    color: "#000000",
  },
  drawerClose: {
    fontSize: 20,
    color: "#6b7280",
    padding: 4,
  },
  drawerSubtitle: {
    fontSize: 13,
    color: "#6b7280",
    marginTop: 4,
  },
  drawerDivider: {
    height: 1,
    backgroundColor: "#e5e7eb",
    marginVertical: 20,
  },
  drawerItem: {
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#f3f4f6",
  },
  drawerItemText: {
    fontSize: 16,
    fontWeight: "600",
    color: "#111827",
  },
  drawerFooter: {
    marginTop: "auto",
    borderTopWidth: 1,
    borderTopColor: "#e5e7eb",
    paddingTop: 16,
  },
  drawerDeleteItem: {
    paddingVertical: 10,
    alignItems: "center",
  },
  drawerDeleteText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#dc2626",
  },
  noGroupHeader: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  drawerSectionTitle: {
    fontSize: 11,
    fontWeight: "700",
    color: "#6b7280",
    textTransform: "uppercase",
    letterSpacing: 1,
    marginBottom: 8,
  },
  drawerGroupItem: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    marginBottom: 6,
    backgroundColor: "#f3f4f6",
  },
  drawerGroupItemActive: {
    backgroundColor: "#000000",
  },
  drawerGroupText: {
    fontSize: 14,
    fontWeight: "600",
    color: "#111827",
  },
  drawerGroupTextActive: {
    color: "#ffffff",
  },
  drawerAddGroupButton: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "#111827",
    alignItems: "center",
    marginTop: 4,
  },
  drawerAddGroupText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#111827",
  },
});
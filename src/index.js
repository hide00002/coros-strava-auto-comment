export default {
  async scheduled(event, env, ctx) {
    console.log('Coros to Strava Auto Comment started');
    
    try {
      // ステップ1: Strava リフレッシュトークンを使って新しいアクセストークンを取得
      console.log('Refreshing Strava access token...');
      
      const tokenResponse = await fetch('https://www.strava.com/oauth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          client_id: env.STRAVA_CLIENT_ID,
          client_secret: env.STRAVA_CLIENT_SECRET,
          refresh_token: env.STRAVA_REFRESH_TOKEN,
          grant_type: 'refresh_token'
        })
      });

      if (!tokenResponse.ok) {
        throw new Error(`Strava token refresh failed: ${tokenResponse.status}`);
      }

      const tokenData = await tokenResponse.json();
      const accessToken = tokenData.access_token;
      console.log('Access token refreshed successfully');

      // ステップ2: Strava API からプロフィール情報を取得（体重を参照）
      const athleteResponse = await fetch('https://www.strava.com/api/v3/athlete', {
        headers: {
          'Authorization': `Bearer ${accessToken}`
        }
      });

      if (!athleteResponse.ok) {
        throw new Error(`Strava athlete API error: ${athleteResponse.status}`);
      }

      const athlete = await athleteResponse.json();
      const currentWeight = athlete.weight || 58;

      // ステップ3: Strava API から最新のアクティビティを取得
      const activitiesResponse = await fetch('https://www.strava.com/api/v3/athlete/activities?per_page=5', {
        headers: {
          'Authorization': `Bearer ${accessToken}`
        }
      });

      if (!activitiesResponse.ok) {
        throw new Error(`Strava API error: ${activitiesResponse.status}`);
      }

      const activities = await activitiesResponse.json();
      
      if (!activities || activities.length === 0) {
        console.log('No activities found');
        return;
      }

      // ステップ4: 最新のアクティビティを処理
      const activity = activities[0];
      console.log(`Processing activity: ${activity.name}`);

      // ステップ5: 既存のコメントをチェック
      const commentsResponse = await fetch(`https://www.strava.com/api/v3/activities/${activity.id}/comments`, {
        headers: {
          'Authorization': `Bearer ${accessToken}`
        }
      });

      const comments = await commentsResponse.json() || [];
      const aiCommentExists = comments.some(c => c.text.includes('【自動分析】'));
      
      if (aiCommentExists) {
        console.log('AI comment already exists');
        return;
      }

      // ステップ6: ランナー情報を設定
      const runnerInfo = {
        birthDate: '1983-05-16',
        gender: '男性',
        height: 165,
        weight: currentWeight,
        maxHeartRate: 200
      };

      // 年齢を計算
      const birthDate = new Date(runnerInfo.birthDate);
      const today = new Date();
      let age = today.getFullYear() - birthDate.getFullYear();
      const monthDiff = today.getMonth() - birthDate.getMonth();
      if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
        age--;
      }

      // ステップ7: Claude API で詳細な分析を生成
      const analysisPrompt = `
あなたはランニング専門のコーチです。以下のトレーニングデータから、定量分析・定性分析・フォーム分析を含む詳細なフィードバックをしてください。

【トレーニング情報】
活動名: ${activity.name}
距離: ${(activity.distance / 1000).toFixed(2)} km
実施時間: ${Math.floor(activity.moving_time / 60)} 分
平均ペース: ${activity.average_speed ? (3.6 / activity.average_speed).toFixed(2) + ' 分/km' : 'N/A'}
平均心拍数: ${activity.average_heartrate ? Math.round(activity.average_heartrate) + ' bpm' : 'N/A'}
最大心拍数: ${activity.max_heartrate ? Math.round(activity.max_heartrate) + ' bpm' : 'N/A'}
獲得標高: ${activity.total_elevation_gain ? Math.round(activity.total_elevation_gain) + ' m' : 'N/A'}

【ランナー情報】
年齢: ${age}歳（${runnerInfo.birthDate}生まれ）
性別: ${runnerInfo.gender}
身長: ${runnerInfo.height}cm
体重: ${runnerInfo.weight}kg（Stravaから自動参照）
推定最大心拍数: ${runnerInfo.maxHeartRate}bpm
BMI: ${(runnerInfo.weight / ((runnerInfo.height / 100) ** 2)).toFixed(1)}

【分析の要件】
1. **定量分析**：距離、ペース、心拍数、標高から客観的に評価。最大心拍数の何％で運動していたか、強度ゾーンの分析を含む
2. **定性分析**：${age}歳の体力レベル、疲労度、トレーニング効果の評価
3. **フォーム分析**：心拍数の変動パターン、ペース配分の安定性からフォームや走行効率を推測
4. **改善提案**：身長${runnerInfo.height}cm・体重${runnerInfo.weight}kgの体格に合わせた、次回に向けた具体的なアドバイス

Stravaへの投稿用なので、各セクション60-80字程度、合計250字程度に収めてください。励ましと専門的なアドバイスのバランスを取ってください。

【出力形式】
■ 定量分析
[フィードバック]

■ 定性分析  
[フィードバック]

■ フォーム分析
[フィードバック]

■ 改善提案
[フィードバック]
`;

      const claudeResponse = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': env.CLAUDE_API_KEY,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          model: 'claude-opus-4-1',
          max_tokens: 800,
          messages: [
            {
              role: 'user',
              content: analysisPrompt
            }
          ]
        })
      });

      if (!claudeResponse.ok) {
        throw new Error(`Claude API error: ${claudeResponse.status}`);
      }

      const claudeData = await claudeResponse.json();
      const feedback = claudeData.content[0].text;

      // ステップ8: Strava にコメント投稿（複数に分割）
      const sections = feedback.split('■').filter(s => s.trim());
      
      for (const section of sections) {
        const commentBody = `【自動分析】\n${section.trim()}`;
        
        const postResponse = await fetch(`https://www.strava.com/api/v3/activities/${activity.id}/comments`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            body: commentBody
          })
        });

        if (!postResponse.ok) {
          console.error(`Failed to post comment: ${postResponse.status}`);
        } else {
          console.log('Comment posted successfully');
          // API レート制限を避けるため、少し待機
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
      
    } catch (error) {
      console.error('Error:', error.message);
      throw error;
    }
  }
};
